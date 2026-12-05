import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export const GMAIL_RETRIEVAL_MAX_ATTEMPTS = 5;
const WORKER_LOCK = 1793900000;

export interface GmailDiscoveryCursor {
  from: number;
  to: number;
  pageToken: string | null;
  finished: boolean;
  pages: number;
}

interface Retrieval {
  messageId: string;
  attempts: number;
}

@Injectable()
export class GmailDiscoveryStore {
  constructor(
    @InjectDataSource('intelligence') private readonly dataSource: DataSource,
  ) {}

  // The lock protects checkpoints across replicas that share the Intelligence DB.
  async withWorkerLock(run: () => Promise<void>): Promise<void> {
    const runner = this.dataSource.createQueryRunner();
    try {
      const [{ locked }] = await runner.query(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [WORKER_LOCK],
      );
      if (!locked) return;
      try {
        await run();
      } finally {
        await runner.query('SELECT pg_advisory_unlock($1)', [WORKER_LOCK]);
      }
    } finally {
      await runner.release();
    }
  }

  async readCursor(stream: string): Promise<GmailDiscoveryCursor | undefined> {
    const [row] = await this.dataSource.query(
      `SELECT window_start::double precision AS "from", window_end::double precision AS "to",
              page_token AS "pageToken", finished, pages
       FROM recruiter_gmail_discovery WHERE stream = $1`,
      [stream],
    );
    return row;
  }

  async savePage(
    stream: string,
    cursor: GmailDiscoveryCursor,
    messageIds: string[],
    recovery: boolean,
  ): Promise<void> {
    // Advance only once the IDs are durable. On restart the retrieval queue is independent
    // of Gmail labels, paging tokens and the discovery time window.
    await this.dataSource.transaction(async (manager) => {
      if (messageIds.length) {
        await manager.query(
          `INSERT INTO recruiter_gmail_retrieval (message_id, recovery_stream)
           SELECT ids.message_id, $2
           FROM unnest($1::text[]) AS ids(message_id)
           WHERE NOT EXISTS (
             SELECT 1 FROM email_processing_audit audit WHERE audit."gmailMessageId" = ids.message_id
           )
           ON CONFLICT (message_id) DO UPDATE SET
             attempts = 0, retry_at = now(), recovery_stream = EXCLUDED.recovery_stream
           WHERE EXCLUDED.recovery_stream IS NOT NULL
             AND recruiter_gmail_retrieval.attempts >= $3
             AND recruiter_gmail_retrieval.recovery_stream IS DISTINCT FROM EXCLUDED.recovery_stream`,
          [messageIds, recovery ? stream : null, GMAIL_RETRIEVAL_MAX_ATTEMPTS],
        );
      }
      await manager.query(
        `INSERT INTO recruiter_gmail_discovery
             (stream, window_start, window_end, page_token, finished, pages)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (stream) DO UPDATE SET
           window_start = EXCLUDED.window_start, window_end = EXCLUDED.window_end,
           page_token = EXCLUDED.page_token, finished = EXCLUDED.finished, pages = EXCLUDED.pages`,
        [
          stream,
          cursor.from,
          cursor.to,
          cursor.pageToken,
          cursor.finished,
          cursor.pages,
        ],
      );
    });
  }

  async hasQueueCapacity(): Promise<boolean> {
    const [{ pending }] = await this.dataSource.query(
      `SELECT count(*)::int AS pending FROM (
         SELECT 1 FROM recruiter_gmail_retrieval WHERE attempts < $1 LIMIT 300
       ) pending`,
      [GMAIL_RETRIEVAL_MAX_ATTEMPTS],
    );
    return pending < 300;
  }

  listRetrievals(limit: number): Promise<Retrieval[]> {
    return this.dataSource.query(
      `SELECT message_id AS "messageId", attempts FROM recruiter_gmail_retrieval
       WHERE attempts < $1 AND retry_at <= now()
       ORDER BY retry_at, message_id LIMIT $2`,
      [GMAIL_RETRIEVAL_MAX_ATTEMPTS, limit],
    );
  }

  async acknowledge(messageId: string): Promise<void> {
    await this.dataSource.query(
      'DELETE FROM recruiter_gmail_retrieval WHERE message_id = $1',
      [messageId],
    );
  }

  async deferUntilAuditAvailable(messageId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE recruiter_gmail_retrieval SET retry_at = now() + interval '2 minutes'
       WHERE message_id = $1`,
      [messageId],
    );
  }

  async retry(messageId: string, attempts: number): Promise<void> {
    await this.dataSource.query(
      `UPDATE recruiter_gmail_retrieval SET attempts = $2,
         retry_at = now() + make_interval(mins => $3)
       WHERE message_id = $1`,
      [messageId, attempts, 2 ** attempts],
    );
  }
}
