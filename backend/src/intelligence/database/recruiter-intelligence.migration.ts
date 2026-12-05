import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecruiterIntelligence1794000000000 implements MigrationInterface {
  name = 'RecruiterIntelligence1794000000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE ri_contacts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id integer NOT NULL,
        email text NOT NULL,
        details jsonb NOT NULL DEFAULT '{}',
        discovered_at timestamptz NOT NULL DEFAULT now(),
        archived_at timestamptz,
        UNIQUE (owner_id, email),
        UNIQUE (owner_id, id)
      );
      CREATE TABLE ri_contact_sources (
        owner_id integer NOT NULL,
        contact_id uuid NOT NULL,
        kind text NOT NULL,
        reference text NOT NULL,
        evidence text NOT NULL,
        observed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, contact_id, kind, reference),
        FOREIGN KEY (owner_id, contact_id) REFERENCES ri_contacts(owner_id, id)
      );
      CREATE TABLE ri_cv (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id integer NOT NULL,
        filename text NOT NULL,
        mime text NOT NULL,
        content bytea NOT NULL,
        is_default boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX ri_cv_one_default ON ri_cv(owner_id) WHERE is_default;
      CREATE TABLE ri_outreach (
        id uuid PRIMARY KEY,
        owner_id integer NOT NULL,
        contact_id uuid NOT NULL,
        fingerprint text NOT NULL,
        recipient text NOT NULL,
        subject text NOT NULL,
        attachment_name text,
        state text NOT NULL CHECK (state IN ('sending', 'sent', 'uncertain', 'failed')),
        gmail_id text,
        thread_id text,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (owner_id, id),
        FOREIGN KEY (owner_id, contact_id) REFERENCES ri_contacts(owner_id, id)
      );
      CREATE UNIQUE INDEX ri_outreach_active_fingerprint
        ON ri_outreach(owner_id, fingerprint) WHERE state <> 'failed';
      CREATE TABLE ri_communications (
        owner_id integer NOT NULL,
        contact_id uuid NOT NULL,
        gmail_id text NOT NULL,
        thread_id text,
        direction text NOT NULL CHECK (direction IN ('incoming','outgoing')),
        subject text NOT NULL,
        occurred_at timestamptz NOT NULL,
        PRIMARY KEY (owner_id, contact_id, gmail_id),
        FOREIGN KEY (owner_id, contact_id) REFERENCES ri_contacts(owner_id, id)
      );
      CREATE INDEX ri_communications_thread ON ri_communications(owner_id, thread_id);
      CREATE INDEX ri_communications_recent ON ri_communications(owner_id, occurred_at DESC);
      CREATE TABLE ri_scans (
        owner_id integer NOT NULL,
        stream text NOT NULL,
        state jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, stream)
      );
      CREATE TABLE ri_mail_seen (
        owner_id integer NOT NULL,
        gmail_id text NOT NULL,
        disposition text NOT NULL,
        PRIMARY KEY (owner_id, gmail_id)
      );
      CREATE TABLE ri_web_sources (
        owner_id integer NOT NULL,
        url text NOT NULL,
        revisited_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, url)
      );
      CREATE TABLE ri_opportunities (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id integer NOT NULL,
        kind text NOT NULL CHECK (kind IN ('job','growth')),
        dedup_key text NOT NULL,
        url_key text NOT NULL,
        company text,
        title text NOT NULL,
        location text,
        company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
        website text,
        source_url text NOT NULL,
        source_name text,
        gmail_id text,
        evidence text NOT NULL,
        certainty text,
        signal_date date,
        discovered_at timestamptz NOT NULL DEFAULT now(),
        process_id integer,
        archived_at timestamptz,
        UNIQUE (owner_id, kind, dedup_key)
      );
      CREATE UNIQUE INDEX ri_job_url ON ri_opportunities(owner_id, url_key) WHERE kind='job';
      CREATE INDEX ri_opportunities_recent ON ri_opportunities(owner_id, kind, discovered_at DESC);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE ri_opportunities, ri_web_sources, ri_mail_seen, ri_scans,
        ri_communications, ri_outreach, ri_cv, ri_contact_sources, ri_contacts
    `);
  }
}
