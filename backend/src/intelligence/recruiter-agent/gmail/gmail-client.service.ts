import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { google, gmail_v1 } from 'googleapis';

import type { IncomingEmail } from '../recruiter-agent.types';

export class GmailSendError extends Error {
  constructor(readonly status: number) {
    super('Gmail rejected the send request');
  }
}

@Injectable()
export class GmailClientService {
  private gmail?: gmail_v1.Gmail;
  private mailbox?: string;
  private oauth?: InstanceType<typeof google.auth.OAuth2>;

  constructor(private readonly configService: ConfigService) {}

  async listMessageIds(
    from: number,
    to: number,
    pageToken?: string | null,
    options?: { includeSent: boolean; search?: string },
  ) {
    const query = [
      `after:${from} before:${to}`,
      '-in:drafts',
      options?.includeSent ? '' : '-in:sent',
      options?.search,
    ]
      .filter(Boolean)
      .join(' ');
    const response = await this.getGmailClient().users.messages.list(
      {
        userId: 'me',
        q: query,
        includeSpamTrash: false,
        maxResults: 50,
        pageToken: pageToken ?? undefined,
      },
      { timeout: 15_000 },
    );
    return {
      messageIds: [
        ...new Set(
          (response.data.messages ?? []).flatMap(({ id }) => (id ? [id] : [])),
        ),
      ],
      nextPageToken: response.data.nextPageToken ?? null,
    };
  }

  async getEmail(
    messageId: string,
    includeContactMetadata = false,
  ): Promise<IncomingEmail> {
    const response = await this.getGmailClient().users.messages.get(
      {
        userId: 'me',
        id: messageId,
        format: 'full',
      },
      { timeout: 15_000 },
    );

    const message = response.data;

    const receivedAt = new Date(Number(message.internalDate));
    if (!message.internalDate || !Number.isFinite(receivedAt.getTime())) {
      throw new Error('Gmail message has no valid internal date');
    }
    return {
      id: messageId,
      threadId: message.threadId ?? undefined,
      from: this.getHeader(message.payload, 'From'),
      subject: this.getHeader(message.payload, 'Subject'),
      body: this.extractBody(message.payload),
      ...(includeContactMetadata
        ? {
            to: this.getHeader(message.payload, 'To'),
            replyTo: this.getHeader(message.payload, 'Reply-To'),
            messageHeaderId: this.getHeader(message.payload, 'Message-ID'),
            sent: message.labelIds?.includes('SENT') ?? false,
            links: this.extractLinks(message.payload),
          }
        : {}),
      receivedAt,
    };
  }

  async mailboxAddress(): Promise<string> {
    if (this.mailbox) return this.mailbox;
    const response = await this.getGmailClient().users.getProfile(
      { userId: 'me' },
      { timeout: 10_000 },
    );
    if (!response.data.emailAddress)
      throw new Error('Gmail mailbox address unavailable');
    this.mailbox = response.data.emailAddress;
    return this.mailbox;
  }

  async sendingAddress(): Promise<string | null> {
    // Use a fresh access token to inspect the effective grant before submitting mail.
    this.getGmailClient();
    const access = await this.oauth?.getAccessToken();
    if (!access?.token || !this.oauth) return null;
    const grant = await this.oauth.getTokenInfo(access.token);
    if (
      !grant.scopes.some((scope) =>
        [
          'https://www.googleapis.com/auth/gmail.send',
          'https://www.googleapis.com/auth/gmail.modify',
          'https://mail.google.com/',
        ].includes(scope),
      )
    )
      return null;
    return this.mailboxAddress();
  }

  async sendApprovedMime(raw: Buffer) {
    this.getGmailClient();
    const access = await this.oauth?.getAccessToken();
    if (!access?.token) throw new GmailSendError(401);
    // A single POST. The OAuth and HTTP clients must not replay a send after a failed response.
    const response = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(25_000),
        headers: {
          Authorization: 'Bearer ' + access.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: raw.toString('base64url') }),
      },
    );
    if (!response.ok) throw new GmailSendError(response.status);
    return (await response.json()) as gmail_v1.Schema$Message;
  }

  private extractLinks(
    payload: gmail_v1.Schema$MessagePart | undefined,
  ): string[] {
    if (!payload) return [];
    const html = this.findMimePart(payload, 'text/html')?.body?.data;
    if (!html) return [];
    const content = this.decodeBody(html).slice(0, 250_000);
    return [...content.matchAll(/\bhref=["'](https?:\/\/[^"'\s<>]+)["']/gi)]
      .slice(0, 150)
      .map((match) => match[1].replace(/&amp;/g, '&'));
  }

  private getGmailClient(): gmail_v1.Gmail {
    if (this.gmail) return this.gmail;

    const oauth2Client = new google.auth.OAuth2(
      this.configService.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      this.configService.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
    );

    oauth2Client.setCredentials({
      refresh_token: this.configService.getOrThrow<string>(
        'GOOGLE_REFRESH_TOKEN',
      ),
    });

    this.oauth = oauth2Client;
    this.gmail = google.gmail({
      version: 'v1',
      auth: oauth2Client,
    });
    return this.gmail;
  }

  private getHeader(
    payload: gmail_v1.Schema$MessagePart | undefined,
    headerName: string,
  ): string {
    return (
      payload?.headers?.find(
        ({ name }) => name?.toLowerCase() === headerName.toLowerCase(),
      )?.value ?? ''
    );
  }

  private extractBody(
    payload: gmail_v1.Schema$MessagePart | undefined,
  ): string {
    if (!payload) {
      return '';
    }

    const plainText = this.findMimePart(payload, 'text/plain');

    if (plainText?.body?.data) {
      return this.decodeBody(plainText.body.data);
    }

    const html = this.findMimePart(payload, 'text/html');

    if (html?.body?.data) {
      return this.htmlToText(this.decodeBody(html.body.data));
    }

    if (payload.body?.data) {
      return this.decodeBody(payload.body.data);
    }

    return '';
  }

  private findMimePart(
    part: gmail_v1.Schema$MessagePart,
    mimeType: string,
  ): gmail_v1.Schema$MessagePart | undefined {
    // An empty first alternative must not hide usable siblings or HTML.
    if (
      part.mimeType === mimeType &&
      part.body?.data &&
      this.decodeBody(part.body.data).trim()
    ) {
      return part;
    }

    for (const child of part.parts ?? []) {
      const found = this.findMimePart(child, mimeType);

      if (found) {
        return found;
      }
    }

    return undefined;
  }

  private decodeBody(data: string): string {
    return Buffer.from(data, 'base64url').toString('utf8');
  }

  private htmlToText(html: string): string {
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+\n/g, '\n')
      .replace(/\n\s+/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }
}
