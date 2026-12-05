import { MigrationInterface, QueryRunner } from 'typeorm';

export class GmailDiscovery1793900000000 implements MigrationInterface {
  name = 'GmailDiscovery1793900000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE recruiter_gmail_discovery (
        stream text PRIMARY KEY,
        window_start bigint NOT NULL,
        window_end bigint NOT NULL,
        page_token text,
        finished boolean NOT NULL,
        pages integer NOT NULL
      )
    `);
    await runner.query(`
      CREATE TABLE recruiter_gmail_retrieval (
        message_id text PRIMARY KEY,
        attempts integer NOT NULL DEFAULT 0,
        retry_at timestamptz NOT NULL DEFAULT now(),
        recovery_stream text
      )
    `);
    await runner.query(`
      CREATE INDEX recruiter_gmail_retrieval_ready
      ON recruiter_gmail_retrieval (retry_at, message_id) WHERE attempts < 5
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE recruiter_gmail_retrieval');
    await runner.query('DROP TABLE recruiter_gmail_discovery');
  }
}
