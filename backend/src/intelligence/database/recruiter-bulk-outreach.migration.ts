import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecruiterBulkOutreach1794100000000 implements MigrationInterface {
  name = 'RecruiterBulkOutreach1794100000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE ri_bulk_operations (
        owner_id integer NOT NULL, id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        cancelled_at timestamptz, PRIMARY KEY (owner_id,id)
      );
      CREATE TABLE ri_bulk_recipients (
        owner_id integer NOT NULL, operation_id uuid NOT NULL, contact_id uuid NOT NULL,
        recipient text NOT NULL, subject text NOT NULL, body text, cv_id uuid, cv_name text,
        position integer NOT NULL, state text NOT NULL DEFAULT 'pending'
          CHECK (state IN ('pending','sending','sent','failed','uncertain','cancelled')),
        request_id uuid, error text, attempts integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id,operation_id,contact_id),
        FOREIGN KEY (owner_id,operation_id) REFERENCES ri_bulk_operations(owner_id,id),
        FOREIGN KEY (owner_id,contact_id) REFERENCES ri_contacts(owner_id,id)
      );
      CREATE TABLE ri_bulk_attempts (
        owner_id integer NOT NULL, operation_id uuid NOT NULL, contact_id uuid NOT NULL, request_id uuid NOT NULL,
        state text NOT NULL DEFAULT 'sending', error text, submitted_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
        PRIMARY KEY (owner_id,operation_id,contact_id,request_id),
        FOREIGN KEY (owner_id,operation_id,contact_id) REFERENCES ri_bulk_recipients(owner_id,operation_id,contact_id)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE ri_bulk_attempts, ri_bulk_recipients, ri_bulk_operations',
    );
  }
}
