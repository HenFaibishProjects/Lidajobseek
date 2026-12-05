import { RecruiterMailDiscoveryService } from '../../recruiter-intelligence/recruiter-mail-discovery.service';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DEFAULT_RECRUITER_RESEARCH_PROVIDER } from '../../config/environment';
import { ResearchHandoffService } from '../handoff/research-handoff.service';
import { EmailProcessingAuditService } from '../audit/email-processing-audit.service';
import { RecruiterEmailPipelineService } from '../agent/recruiter-email-pipeline.service';
import { agentErrorDetails } from '../agent/agent-error';
import { GmailClientService } from './gmail-client.service';
import {
  GmailDiscoveryStore,
  GMAIL_RETRIEVAL_MAX_ATTEMPTS,
} from './gmail-discovery.store';
import type { GmailDiscoveryCursor } from './gmail-discovery.store';
import { prefilterRecruiterEmail } from '../prefilter/recruiter-email-prefilter';
import type { IncomingEmail } from '../recruiter-agent.types';

const LIVE_STREAM = 'live';
const HOUR_SECONDS = 3_600;
const FIRST_POLL_LOOKBACK = HOUR_SECONDS;
const MAX_AUTOMATIC_LOOKBACK = 72 * HOUR_SECONDS;
const OVERLAP_SECONDS = 300;
const RECOVERY_PAGE_LIMIT = 10;

@Injectable()
export class GmailTriggerService implements OnModuleInit {
  private readonly logger = new Logger(GmailTriggerService.name);
  private polling = false;

  constructor(
    private readonly gmailClient: GmailClientService,
    private readonly audit: EmailProcessingAuditService,
    private readonly pipeline: RecruiterEmailPipelineService,
    private readonly handoffs: ResearchHandoffService,
    private readonly config: ConfigService,
    private readonly discovery: GmailDiscoveryStore,
    private readonly recruiterMail: RecruiterMailDiscoveryService,
  ) {}

  private get enabled(): boolean {
    const value = this.config.get<boolean | string>(
      'RECRUITER_GMAIL_POLLING_ENABLED',
    );
    return value === true || value === 'true';
  }

  onModuleInit(): void {
    this.logger.log({
      event: 'recruiter-gmail-polling-configured',
      enabled: this.enabled,
    });
    if (!this.enabled) return;
    const provider =
      this.config.get<string>('RECRUITER_RESEARCH_PROVIDER') ??
      DEFAULT_RECRUITER_RESEARCH_PROVIDER;
    const researchKey =
      provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY';
    const missing = [researchKey, 'TAVILY_API_KEY', 'FIRECRAWL_API_KEY'].filter(
      (key) => !this.config.get<string>(key)?.trim(),
    );
    if (missing.length) {
      this.logger.warn({
        event: 'recruiter-quick-research-configuration-incomplete',
        missing,
      });
    }
  }

  @Interval(60_000)
  async pollInbox(): Promise<void> {
    if (!this.enabled || this.polling) return;
    this.polling = true;
    try {
      await this.discovery.withWorkerLock(async () => {
        try {
          await this.discoverLive();
          await this.discoverRecovery();
        } catch (error) {
          this.logger.error({
            event: 'recruiter-gmail-discovery-state-failed',
            ...agentErrorDetails(error),
          });
        }
        try {
          await this.processAuditRetries();
        } catch (error) {
          this.logger.error({
            event: 'recruiter-audit-retry-read-failed',
            ...agentErrorDetails(error),
          });
        }
        try {
          await this.processRetrievals();
        } catch (error) {
          this.logger.error({
            event: 'recruiter-gmail-retrieval-state-failed',
            ...agentErrorDetails(error),
          });
        }
        try {
          await this.handoffs.retryNotifications();
        } catch (error) {
          this.logger.warn({
            event: 'research-handoff-notification-retry-failed',
            ...agentErrorDetails(error),
          });
        }
        try {
          await this.recruiterMail.tick();
        } catch (error) {
          this.logger.warn({ event: 'recruiter-directory-gmail-scan-failed', ...agentErrorDetails(error) });
        }
      });
    } catch (error) {
      this.logger.error({
        event: 'recruiter-gmail-worker-lock-failed',
        ...agentErrorDetails(error),
      });
    } finally {
      this.polling = false;
    }
  }

  private async discoverLive(): Promise<void> {
    const previous = await this.discovery.readCursor(LIVE_STREAM);
    const to = Math.floor(Date.now() / 1000);
    if (previous?.finished && previous.to >= to) return;
    const since = previous
      ? previous.to - OVERLAP_SECONDS
      : to - FIRST_POLL_LOOKBACK;
    const from = Math.max(since, to - MAX_AUTOMATIC_LOOKBACK);
    if (previous?.finished && since < from) {
      this.logger.warn({
        event: 'recruiter-gmail-automatic-catch-up-capped',
        oldestAutomaticTime: new Date(from * 1000).toISOString(),
      });
    }
    const cursor =
      previous && !previous.finished
        ? previous
        : { from, to, pageToken: null, finished: false, pages: 0 };
    await this.discoverPages(LIVE_STREAM, cursor, 2, false);
  }

  private async discoverRecovery(): Promise<void> {
    const fromDate = this.config.get<string>('RECRUITER_GMAIL_RECOVERY_FROM');
    const toDate = this.config.get<string>('RECRUITER_GMAIL_RECOVERY_TO');
    if (!fromDate || !toDate) return;
    const from = Date.parse(fromDate) / 1000;
    const to = Date.parse(toDate) / 1000;
    const stream = `recovery:${from}:${to}`;
    const previous = await this.discovery.readCursor(stream);
    if (previous?.finished) return;
    const cursor = previous ?? {
      from,
      to,
      pageToken: null,
      finished: false,
      pages: 0,
    };
    await this.discoverPages(stream, cursor, 1, true);
  }

  private async discoverPages(
    stream: string,
    cursor: GmailDiscoveryCursor,
    pageBudget: number,
    recovery: boolean,
  ): Promise<void> {
    for (let page = 0; page < pageBudget && !cursor.finished; page++) {
      if (!(await this.discovery.hasQueueCapacity())) return;
      let result: Awaited<ReturnType<GmailClientService['listMessageIds']>>;
      try {
        result = await this.gmailClient.listMessageIds(
          cursor.from,
          cursor.to,
          cursor.pageToken,
        );
      } catch (error) {
        const details = agentErrorDetails(error);
        if (cursor.pageToken && details.status === 400) {
          // Resume the same time window from its first page, without discarding queued IDs.
          await this.discovery.savePage(
            stream,
            { ...cursor, pageToken: null },
            [],
            recovery,
          );
        }
        this.logger.error({
          event: 'recruiter-gmail-list-failed',
          stream,
          ...details,
        });
        return;
      }
      const lastSuccessfulGmailConnection = new Date().toISOString();
      const pages = cursor.pages + 1;
      const limited =
        recovery &&
        pages >= RECOVERY_PAGE_LIMIT &&
        Boolean(result.nextPageToken);
      cursor = {
        ...cursor,
        pageToken: result.nextPageToken,
        pages,
        finished: !result.nextPageToken || limited,
      };
      await this.discovery.savePage(
        stream,
        cursor,
        result.messageIds,
        recovery,
      );
      this.logger.log({
        event: 'recruiter-gmail-discovery-page',
        stream,
        lastSuccessfulGmailConnection,
        discovered: result.messageIds.length,
        finished: cursor.finished,
      });
      if (limited)
        this.logger.warn({
          event: 'recruiter-gmail-recovery-page-limit',
          stream,
          pages,
        });
    }
  }

  private async processAuditRetries(): Promise<void> {
    for (const email of (await this.audit.listRetryableEmails()).slice(0, 3)) {
      this.logger.log({
        event: 'recruiter-audit-retry-started',
        gmailMessageId: email.id,
      });
      await this.processEmail(email);
    }
  }

  private async processRetrievals(): Promise<void> {
    const entries = await this.discovery.listRetrievals(6);
    let retrieved = 0;
    let failed = 0;
    for (const entry of entries) {
      const { messageId } = entry;
      if (await this.audit.hasAuditRecord(messageId)) {
        await this.discovery.acknowledge(messageId);
        continue;
      }
      let email: IncomingEmail;
      try {
        email = await this.gmailClient.getEmail(messageId);
        retrieved++;
      } catch (error) {
        failed++;
        const attempt = entry.attempts + 1;
        await this.discovery.retry(messageId, attempt);
        this.logger.warn({
          event: 'recruiter-gmail-message-fetch-failed',
          gmailMessageId: messageId,
          attempt,
          exhausted: attempt >= GMAIL_RETRIEVAL_MAX_ATTEMPTS,
          ...agentErrorDetails(error),
        });
        continue;
      }

      await this.processEmail(email);
      // A pipeline failure after creation belongs to audit retries. Before creation, leave
      // the Gmail ID queued so startup, filter or transient database problems cannot lose it.
      if (await this.audit.hasAuditRecord(messageId)) {
        await this.discovery.acknowledge(messageId);
      } else {
        await this.discovery.deferUntilAuditAvailable(messageId);
      }
    }
    if (entries.length)
      this.logger.log({
        event: 'recruiter-gmail-retrieval-batch',
        retrieved,
        failed,
      });
  }

  private async processEmail(email: IncomingEmail): Promise<void> {
    try {
      await this.pipeline.process(email, prefilterRecruiterEmail(email));
    } catch (error) {
      this.logger.error({
        event: 'recruiter-email-processing-failed',
        gmailMessageId: email.id,
        ...agentErrorDetails(error),
      });
    }
  }
}
