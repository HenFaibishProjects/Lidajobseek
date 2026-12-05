import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';
import addressparser from 'nodemailer/lib/addressparser';
import { GmailClientService } from '../recruiter-agent/gmail/gmail-client.service';
import { agentErrorDetails } from '../recruiter-agent/agent/agent-error';
import type { IncomingEmail } from '../recruiter-agent/recruiter-agent.types';
import { RecruiterDirectoryService } from './recruiter-directory.service';
import { JobWatchImportService } from './job-watch-import.service';
import {
  CandidateContact,
  ContactSource,
  isRecruitmentMailbox,
  normalizeEmail,
  usableProfessionalEmail,
  webUrl,
} from './recruiter-intelligence.types';

const hiring =
  /\b(?:recruit(?:er|ment|ing)|talent acquisition|hiring|interview|job application|candidacy|hiring process|career opportunity|job opportunity|open position|open role|job posting|my (?:cv|resume)|résumé|cv attached|screening call)\b|מגייס[תים]*|גיוס|ראיון|ריאיון|משרה|מועמדות|קורות חיים|תהליך קבלה/i;
const bulk =
  /\b(?:promotional offer|shopping cart|registration for our webinar|discount code)\b|מבצע מיוחד/i;
const systemSender =
  /@(?:[^@.]+\.)?(?:calendar\.google\.com|googlegroups\.com|mailchimp\.com)$/i;
const trackedType =
  /talent acquisition|recruiter|recruitment consultant|head of talent|tech recruiter|מגייס[תים]*|גיוס/i;

interface MailCheckpoint {
  from: number;
  to: number;
  pageToken: string | null;
  lastPage: boolean;
  pending: { id: string; attempts: number }[];
  finished: boolean;
  scanned: number;
  failed: number;
  contacts: number;
  jobs: number;
}

function checkpoint(from: number, to: number): MailCheckpoint {
  return {
    from,
    to,
    pageToken: null,
    lastPage: false,
    pending: [],
    finished: false,
    scanned: 0,
    failed: 0,
    contacts: 0,
    jobs: 0,
  };
}
function yearAgo(now: Date): number {
  const year = now.getUTCFullYear() - 1;
  const lastDay = new Date(
    Date.UTC(year, now.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return Math.floor(
    Date.UTC(
      year,
      now.getUTCMonth(),
      Math.min(now.getUTCDate(), lastDay),
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds(),
    ) / 1000,
  );
}
function addresses(value: string) {
  return addressparser(value.slice(0, 2500), { flatten: true })
    .slice(0, 20)
    .map(({ name, address }) => ({
      name: name.trim().slice(0, 120),
      email: normalizeEmail(address),
    }))
    .filter(({ email }) => Boolean(email));
}

@Injectable()
export class RecruiterMailDiscoveryService {
  private readonly logger = new Logger(RecruiterMailDiscoveryService.name);

  constructor(
    private readonly gmail: GmailClientService,
    private readonly directory: RecruiterDirectoryService,
    private readonly jobWatch: JobWatchImportService,
    private readonly config: ConfigService,
  ) {}

  async start(owner: number) {
    if (!this.pollingEnabled())
      throw new ConflictException(
        'Enable the existing Gmail poller before starting the scan.',
      );
    const now = new Date();
    await this.directory.db.query(
      `INSERT INTO ri_scans (owner_id,stream,state) VALUES ($1,'mail-history',$2)
      ON CONFLICT DO NOTHING`,
      [
        owner,
        JSON.stringify(
          checkpoint(yearAgo(now), Math.floor(now.getTime() / 1000)),
        ),
      ],
    );
    return this.status(owner);
  }

  async status(owner: number) {
    const row = await this.read(owner, 'mail-history');
    const live = await this.read(owner, 'mail-live');
    const [latest] = await this.directory.db.query(`SELECT max(updated_at) AS "lastSuccessfulAt" FROM ri_scans
      WHERE owner_id=$1 AND stream IN ('mail-history','mail-live') AND (state->>'finished')::boolean AND (state->>'failed')::int=0`, [owner]);
    const publicState = (state: MailCheckpoint | undefined) =>
      state
        ? {
            from: state.from,
            to: state.to,
            finished: state.finished,
            queued: state.pending.length,
            scanned: state.scanned,
            failed: state.failed,
            contacts: state.contacts,
            jobs: state.jobs,
          }
        : null;
    return {
      enabled: this.pollingEnabled(),
      lastSuccessfulAt: latest?.lastSuccessfulAt ?? null,
      history: publicState(row),
      live: publicState(live),
    };
  }

  // Called by the Phase 1B Gmail worker under its mailbox lock.
  async tick() {
    const owner = await this.directory.ownerId();
    if (!owner) return;
    const history = await this.read(owner, 'mail-history');
    if (!history) return;
    if (!history.finished) {
      await this.advance(owner, 'mail-history', history);
      return;
    }
    const live = await this.read(owner, 'mail-live');
    const now = Math.floor(Date.now() / 1000);
    if (live?.finished && live.to >= now) return;
    const from = Math.max(yearAgo(new Date()), (live?.to ?? history.to) - 300);
    await this.advance(
      owner,
      'mail-live',
      live && !live.finished ? live : checkpoint(from, now),
    );
  }

  private pollingEnabled() {
    const enabled = this.config.get<boolean | string>(
      'RECRUITER_GMAIL_POLLING_ENABLED',
    );
    return enabled === true || enabled === 'true';
  }

  private async read(
    owner: number,
    stream: string,
  ): Promise<MailCheckpoint | undefined> {
    const [row] = await this.directory.db.query(
      'SELECT state FROM ri_scans WHERE owner_id=$1 AND stream=$2',
      [owner, stream],
    );
    return row?.state;
  }

  private save(
    owner: number,
    stream: string,
    state: MailCheckpoint,
    manager = this.directory.db.manager,
  ) {
    return manager.query(
      `INSERT INTO ri_scans (owner_id,stream,state) VALUES ($1,$2,$3)
      ON CONFLICT (owner_id,stream) DO UPDATE SET state=EXCLUDED.state, updated_at=now()`,
      [owner, stream, JSON.stringify(state)],
    );
  }

  private async advance(owner: number, stream: string, state: MailCheckpoint) {
    if (!state.pending.length && !state.lastPage) {
      // Refresh only the lower bound on a long-running scan to honor the rolling 12-month limit.
      const oldest = yearAgo(new Date());
      if (state.to <= oldest) {
        state.finished = true;
        await this.save(owner, stream, state);
        return;
      }
      if (state.from < oldest) {
        // Keep the original Gmail query with a page token. Check message age before storing it.
        if (!state.pageToken) state.from = oldest;
      }
      try {
        const page = await this.gmail.listMessageIds(
          state.from,
          state.to,
          state.pageToken,
          { includeSent: true },
        );
        const seen: { gmail_id: string }[] = await this.directory.db.query(
          'SELECT gmail_id FROM ri_mail_seen WHERE owner_id=$1 AND gmail_id=ANY($2::text[])',
          [owner, page.messageIds],
        );
        const processed = new Set(seen.map((row) => row.gmail_id));
        state.pending = page.messageIds
          .filter((id) => !processed.has(id))
          .map((id) => ({ id, attempts: 0 }));
        state.pageToken = page.nextPageToken;
        state.lastPage = !page.nextPageToken;
        await this.save(owner, stream, state);
      } catch (error) {
        const detail = agentErrorDetails(error);
        if (detail.status === 400 && state.pageToken) {
          state.pageToken = null;
          await this.save(owner, stream, state);
        }
        throw error;
      }
    }

    if (!state.pending.length && !state.lastPage) return;
    const mailbox = state.pending.length
      ? normalizeEmail(await this.gmail.mailboxAddress())
      : '';
    for (let i = 0, count = Math.min(8, state.pending.length); i < count; i++) {
      const current = state.pending.shift()!;
      let results: Awaited<
        ReturnType<RecruiterMailDiscoveryService['interpret']>
      >;
      try {
        const message = await this.gmail.getEmail(current.id, true);
        const mail = {
          ...message,
          subject: message.subject.replace(/\0/g, ''),
          body: message.body.replace(/\0/g, ''),
          from: message.from.replace(/\0/g, ''),
          to: message.to?.replace(/\0/g, ''),
          replyTo: message.replyTo?.replace(/\0/g, ''),
        };
        results =
          mail.receivedAt.getTime() >= yearAgo(new Date()) * 1000
            ? await this.interpret(owner, mail, mailbox)
            : null;
      } catch (error) {
        current.attempts++;
        this.logger.warn({
          event: 'recruiter-directory-gmail-message-failed',
          attempt: current.attempts,
          ...agentErrorDetails(error),
        });
        if (current.attempts < 3) {
          state.pending.push(current);
          await this.save(owner, stream, state);
        } else {
          state.failed++;
          await this.directory.db.transaction(async (manager) => {
            await manager.query(
              `INSERT INTO ri_mail_seen VALUES ($1,$2,'failed') ON CONFLICT DO NOTHING`,
              [owner, current.id],
            );
            await this.save(owner, stream, state, manager);
          });
        }
        continue;
      }
      await this.directory.db.transaction(async (manager) => {
        if (results) {
          state.contacts += await this.storeMail(owner, results, manager);
          for (const job of results.jobs)
            await this.directory.saveOpportunity(owner, job, manager);
          state.jobs += results.jobs.length;
        }
        await manager.query(
          `INSERT INTO ri_mail_seen VALUES ($1,$2,'processed') ON CONFLICT DO NOTHING`,
          [owner, current.id],
        );
        state.scanned++;
        await this.save(owner, stream, state, manager);
      });
    }
    if (state.lastPage && !state.pending.length) {
      state.finished = true;
      await this.save(owner, stream, state);
    }
  }

  private async interpret(owner: number, mail: IncomingEmail, mailbox: string) {
    const from = addresses(mail.from)[0];
    const selfReport =
      mail.sent &&
      from?.email === mailbox &&
      addresses(mail.to ?? '').some(({ email }) => email === mailbox);
    if (
      from &&
      (!mail.sent || selfReport) &&
      this.jobWatch.isReport(from.email, mail.subject, Boolean(selfReport))
    ) {
      return { mail, candidates: [], jobs: await this.jobWatch.extract(mail) };
    }
    const current = mail.body
      .split(
        /^\s*(?:On .*wrote:|>+|-----Original Message-----|בתאריך .*כתב)/im,
      )[0]
      .slice(0, 14_000);
    const context = mail.subject + '\n' + current;
    const relevant = hiring.test(context);
    const participants = mail.sent
      ? addresses(mail.to ?? '')
      : [...addresses(mail.replyTo ?? ''), ...(from ? [from] : [])];
    const known: { email: string; id: string }[] =
      await this.directory.db.query(
        `SELECT c.id,c.email FROM ri_contacts c WHERE c.owner_id=$1 AND
        (c.email=ANY($2::text[]) OR ($3::text IS NOT NULL AND EXISTS (
          SELECT 1 FROM ri_communications m WHERE m.owner_id=c.owner_id AND m.contact_id=c.id AND m.thread_id=$3)))`,
        [owner, participants.map(({ email }) => email), mail.threadId ?? null],
      );
    const byAddress = new Map(known.map(({ email, id }) => [email, id]));
    if (!relevant && !known.length) return null;
    if (!mail.sent && from && systemSender.test(from.email) && !mail.replyTo)
      return null;
    if (
      bulk.test(context) &&
      !/\b(?:interview|application|screening|position)\b|ראיון|ריאיון|מועמדות|תפקיד/i.test(
        context,
      )
    )
      return null;

    const allowed = (email: string) =>
      usableProfessionalEmail(email) && email !== mailbox;
    const candidates = new Map<
      string,
      { candidate: CandidateContact; source: ContactSource; knownId?: string }
    >();
    for (const entry of participants) {
      if (!allowed(entry.email)) continue;
      if (!relevant && !byAddress.has(entry.email)) continue;
      const candidate: CandidateContact = {
        email: entry.email,
        name: entry.name || null,
        type: isRecruitmentMailbox(entry.email)
          ? 'recruitment_mailbox'
          : trackedType.test(entry.name)
            ? 'internal_recruiter'
            : 'professional_contact',
      };
      const signature = current.split(/\r?\n/).slice(-10);
      const hasSignedAddress = signature.some((line) =>
        line.toLowerCase().includes(entry.email),
      );
      if (hasSignedAddress && !mail.sent) {
        const title = signature
          .find((line) => trackedType.test(line) && line.length < 100)
          ?.trim();
        if (title) {
          candidate.title = title;
          if (!isRecruitmentMailbox(entry.email))
            candidate.type = 'internal_recruiter';
          candidate.company =
            title.match(/(?:\s+at\s+|\s+@\s+)([^|]+)$/i)?.[1]?.trim() ?? null;
        }
        const linkedin = signature
          .join(' ')
          .match(/https:\/\/(?:www\.)?linkedin\.com\/in\/[a-z0-9_%.-]+/i)?.[0];
        if (linkedin && webUrl.safeParse(linkedin).success)
          candidate.linkedin = linkedin;
        candidate.phone =
          signature
            .join(' ')
            .match(/(?:\+972[- ]?|0)5\d[- ]?\d{3}[- ]?\d{4}\b/)?.[0] ?? null;
      }
      candidates.set(entry.email, {
        candidate,
        knownId: byAddress.get(entry.email),
        source: {
          kind: 'gmail',
          reference: mail.id,
          evidence: mail.sent
            ? 'Recipient in recruitment-related Sent mail'
            : entry.email === from?.email
              ? 'From header in recruitment correspondence'
              : 'Reply-To in recruitment correspondence',
          observedAt: mail.receivedAt,
        },
      });
    }

    // An ATS sender is not a recruiter. A usable address explicitly given for recruitment in its message can be.
    if (!mail.sent && relevant && !candidates.size) {
      for (const line of current.split(/\r?\n/).slice(-18)) {
        if (
          !/\b(?:contact|recruiter|talent|reach out|email me|recruitment)\b|ליצירת קשר|מגייס|גיוס/i.test(
            line,
          )
        )
          continue;
        for (const match of line.matchAll(
          /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,
        )) {
          const email = normalizeEmail(match[0]);
          if (!allowed(email) || candidates.size >= 3) continue;
          candidates.set(email, {
            candidate: {
              email,
              type: isRecruitmentMailbox(email)
                ? 'recruitment_mailbox'
                : 'professional_contact',
            },
            source: {
              kind: 'gmail',
              reference: mail.id,
              evidence:
                'Email explicitly listed as a professional contact in the message',
              observedAt: mail.receivedAt,
            },
          });
        }
      }
    }
    return { mail, jobs: [], candidates: [...candidates.values()] };
  }

  private async storeMail(
    owner: number,
    {
      mail,
      candidates,
    }: NonNullable<
      Awaited<ReturnType<RecruiterMailDiscoveryService['interpret']>>
    >,
    manager: EntityManager,
  ) {
    const sentAttempt = mail.sent
      ? /^<ri\.([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})@/i.exec(
          mail.messageHeaderId ?? '',
        )?.[1]
      : undefined;
    if (sentAttempt) {
      await manager.query(
        `UPDATE ri_outreach SET state='sent', gmail_id=$3, thread_id=$4
        WHERE owner_id=$1 AND id=$2 AND recipient=ANY($5::text[])`,
        [
          owner,
          sentAttempt,
          mail.id,
          mail.threadId ?? null,
          addresses(mail.to ?? '').map((entry) => entry.email),
        ],
      );
    }
    let count = 0;
    for (const entry of candidates) {
      const id = await this.directory.discover(
        owner,
        entry.candidate,
        entry.source,
        manager,
      );
      if (!entry.knownId) count++;
      if (
        mail.sent ||
        entry.candidate.email === addresses(mail.from)[0]?.email ||
        (entry.candidate.email === addresses(mail.replyTo ?? '')[0]?.email &&
          usableProfessionalEmail(addresses(mail.from)[0]?.email ?? ''))
      ) {
        await manager.query(
          `INSERT INTO ri_communications (owner_id,contact_id,gmail_id,thread_id,direction,subject,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [
            owner,
            id,
            mail.id,
            mail.threadId ?? null,
            mail.sent ? 'outgoing' : 'incoming',
            mail.subject.slice(0, 250),
            mail.receivedAt,
          ],
        );
      }
    }
    return count;
  }
}
