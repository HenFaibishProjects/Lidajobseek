import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EntityManager } from '@mikro-orm/postgresql';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager as IntelligenceManager } from 'typeorm';
import { Contact } from '../../contacts/contact.entity';
import { Process } from '../../processes/process.entity';
import { ProcessesService } from '../../processes/processes.service';
import { AgencyContact } from '../../recruitment-agencies/agency-contact.entity';
import { User } from '../../users/user.entity';
import {
  CandidateContact,
  ContactFields,
  ContactSource,
  DirectoryContact,
  Opportunity,
  normalizeEmail,
  normalizedUrl,
  usableProfessionalEmail,
  webUrl,
} from './recruiter-intelligence.types';

const contactSelect = `
  SELECT c.id, c.email, c.details,
         (SELECT s.kind FROM ri_contact_sources s WHERE s.owner_id=c.owner_id AND s.contact_id=c.id
          ORDER BY s.observed_at, s.kind, s.reference LIMIT 1) AS "primarySource", c.discovered_at AS "discoveredAt",
         h.first AS "firstCommunication", h.last AS "lastCommunication",
         CASE WHEN c.archived_at IS NOT NULL THEN 'archived'
           WHEN h.replied THEN 'replied'
           WHEN h.first_out IS NOT NULL THEN 'contacted' ELSE 'new' END AS status
  FROM ri_contacts c
  LEFT JOIN LATERAL (
    SELECT min(occurred_at) AS first, max(occurred_at) AS last,
           min(occurred_at) FILTER (WHERE direction = 'outgoing') AS first_out,
           bool_or(direction = 'incoming' AND EXISTS (
             SELECT 1 FROM ri_communications outgoing
             WHERE outgoing.owner_id=m.owner_id AND outgoing.contact_id=m.contact_id
               AND outgoing.direction='outgoing' AND outgoing.occurred_at <= m.occurred_at
               AND (outgoing.thread_id=m.thread_id OR outgoing.thread_id IS NULL OR m.thread_id IS NULL)
           )) AS replied
    FROM ri_communications m WHERE m.owner_id = c.owner_id AND m.contact_id = c.id
  ) h ON true`;

type ContactRow = DirectoryContact & { details: ContactFields };
type OpportunityRow = {
  id: string;
  kind: 'job' | 'growth';
  company: string | null;
  company_id: string | null;
  title: string;
  location: string | null;
  website: string | null;
  source_url: string;
  process_id: number | null;
};

@Injectable()
export class RecruiterDirectoryService {
  constructor(
    @InjectDataSource('intelligence') readonly db: DataSource,
    private readonly app: EntityManager,
    private readonly config: ConfigService,
    private readonly processes: ProcessesService,
  ) {}

  async ownerId(): Promise<number | null> {
    const email = this.config.get<string>('INTELLIGENCE_ALLOWED_EMAIL')?.trim();
    if (!email) return null;
    const owner = await this.app
      .fork()
      .createQueryBuilder(User, 'u')
      .select('id')
      .where('lower(u.email) = ?', [email.toLowerCase()])
      .getSingleResult();
    return owner?.id ?? null;
  }

  async list(
    owner: number,
    filter: Parameters<RecruiterDirectoryService['page']>[1],
  ) {
    return (await this.page(owner, filter)).contacts;
  }

  async page(
    owner: number,
    filter: {
      q?: string;
      company?: string;
      type?: string;
      source?: string;
      status?: string;
      offset: number;
    },
  ) {
    const [result]: { total: number; rows: ContactRow[] }[] =
      await this.db.query(
        `WITH matched AS (SELECT * FROM (${contactSelect}
        WHERE c.owner_id = $1
          AND ($2 = '' OR strpos(lower(concat_ws(' ', c.email, c.details->>'name', c.details->>'company', c.details->>'title')), lower($2)) > 0)
          AND ($3 = '' OR strpos(lower(c.details->>'company'), lower($3)) > 0)
          AND ($4 = '' OR c.details->>'type' = $4)
          AND ($5 = '' OR EXISTS (SELECT 1 FROM ri_contact_sources s
               WHERE s.owner_id = c.owner_id AND s.contact_id = c.id AND s.kind = $5))
       ) contacts WHERE CASE WHEN $6 = '' THEN status <> 'archived' ELSE status = $6 END
       ), page AS (
         SELECT * FROM matched ORDER BY "discoveredAt" DESC, id LIMIT 50 OFFSET $7
       )
       SELECT (SELECT count(*)::int FROM matched) AS total,
         COALESCE(jsonb_agg(page ORDER BY page."discoveredAt" DESC, page.id), '[]'::jsonb) AS rows FROM page`,
        [
          owner,
          filter.q ?? '',
          filter.company ?? '',
          filter.type ?? '',
          filter.source ?? '',
          filter.status ?? '',
          filter.offset,
        ],
      );
    return {
      total: result.total,
      contacts: result.rows.map(({ details, ...contact }) => ({
        ...details,
        ...contact,
      })),
    };
  }

  async overview(owner: number) {
    const [counts] = await this.db.query(
      `
      SELECT
        (SELECT count(*)::int FROM ri_contacts WHERE owner_id=$1 AND archived_at IS NULL) AS "activeContacts",
        (SELECT count(*)::int FROM ri_contacts WHERE owner_id=$1 AND archived_at IS NULL AND discovered_at >= now()-interval '24 hours') AS "newContacts",
        (SELECT count(DISTINCT s.contact_id)::int FROM ri_contact_sources s JOIN ri_contacts c
          ON c.owner_id=s.owner_id AND c.id=s.contact_id WHERE s.owner_id=$1 AND c.archived_at IS NULL AND s.kind='gmail') AS "gmailContacts",
        (SELECT count(DISTINCT s.contact_id)::int FROM ri_contact_sources s JOIN ri_contacts c
          ON c.owner_id=s.owner_id AND c.id=s.contact_id WHERE s.owner_id=$1 AND c.archived_at IS NULL AND s.kind='web') AS "webContacts",
        (SELECT count(DISTINCT gmail_id)::int FROM ri_communications WHERE owner_id=$1 AND direction='outgoing') AS "emailsSent",
        (SELECT count(DISTINCT m.gmail_id)::int FROM ri_communications m WHERE m.owner_id=$1 AND m.direction='incoming' AND EXISTS (
          SELECT 1 FROM ri_communications o WHERE o.owner_id=m.owner_id AND o.contact_id=m.contact_id
           AND o.direction='outgoing' AND o.occurred_at <= m.occurred_at AND (o.thread_id=m.thread_id OR o.thread_id IS NULL OR m.thread_id IS NULL))) AS "repliesReceived",
        (SELECT count(*)::int FROM ri_opportunities WHERE owner_id=$1 AND archived_at IS NULL AND kind='job') AS "jobOpportunities",
        (SELECT count(*)::int FROM ri_opportunities WHERE owner_id=$1 AND archived_at IS NULL AND kind='growth') AS "growthOpportunities"
    `,
      [owner],
    );
    return counts;
  }

  async contact(owner: number, id: string): Promise<DirectoryContact> {
    const [row]: ContactRow[] = await this.db.query(
      `${contactSelect} WHERE c.owner_id = $1 AND c.id = $2`,
      [owner, id],
    );
    if (!row) throw new NotFoundException('Contact not found');
    const { details, ...contact } = row;
    return { ...details, ...contact };
  }

  async detail(owner: number, id: string) {
    const contact = await this.contact(owner, id);
    const [sources, history, linked, attempts, alternateAddresses] =
      await Promise.all([
        this.db.query(
          `SELECT kind, reference, evidence, observed_at AS "observedAt" FROM ri_contact_sources
        WHERE owner_id = $1 AND contact_id = $2 ORDER BY observed_at DESC LIMIT 100`,
          [owner, id],
        ),
        this.db.query(
          `SELECT gmail_id AS "gmailId", thread_id AS "threadId", direction, subject, occurred_at AS "occurredAt"
        FROM ri_communications WHERE owner_id = $1 AND contact_id = $2 ORDER BY occurred_at DESC LIMIT 50`,
          [owner, id],
        ),
        this.linkedRecords(owner, contact.email),
        this.db.query(
          `SELECT id, recipient, subject, attachment_name AS "attachmentName", state,
        gmail_id AS "gmailId", thread_id AS "threadId", created_at AS "createdAt"
        FROM ri_outreach WHERE owner_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 20`,
          [owner, id],
        ),
        contact.linkedin
          ? this.db.query(
              `SELECT id,email FROM ri_contacts
        WHERE owner_id=$1 AND id<>$2 AND details->>'linkedin'=$3 ORDER BY discovered_at DESC LIMIT 10`,
              [owner, id, contact.linkedin],
            )
          : Promise.resolve([]),
      ]);
    return {
      ...contact,
      sources,
      history,
      attempts,
      alternateAddresses,
      relatedProcesses: [
        ...new Set(linked.contacts.map((item) => item.process.id)),
      ],
      relatedAgencies: linked.agencies.map((item) => ({
        id: item.agency.id,
        name: item.agency.agencyName,
      })),
    };
  }

  async linkedRecords(owner: number, email: string) {
    const manager = this.app.fork();
    const [contacts, agencies] = await Promise.all([
      manager
        .createQueryBuilder(Contact, 'c')
        .select('*')
        .join('c.process', 'p')
        .where('p.user_id = ? and lower(trim(c.email)) = ?', [owner, email])
        .limit(30)
        .getResultList(),
      manager
        .createQueryBuilder(AgencyContact, 'c')
        .select('*')
        .joinAndSelect('c.agency', 'a')
        .where('a.user_id = ? and lower(trim(c.email)) = ?', [owner, email])
        .limit(30)
        .getResultList(),
    ]);
    return { contacts, agencies };
  }

  async importExisting(owner: number) {
    const manager = this.app.fork();
    const [contacts, agencies] = await Promise.all([
      manager.find(
        Contact,
        { process: { user: owner }, email: { $ne: null } },
        { populate: ['process'], orderBy: { id: 'DESC' }, limit: 500 },
      ),
      manager.find(
        AgencyContact,
        { agency: { user: owner }, email: { $ne: null } },
        { populate: ['agency'], orderBy: { id: 'DESC' }, limit: 500 },
      ),
    ]);
    let imported = 0;
    for (const item of agencies) {
      if (!item.email || !this.existingEmail(item.email)) continue;
      await this.discover(
        owner,
        {
          email: normalizeEmail(item.email),
          name: item.fullName,
          company: item.agency.agencyName,
          title: item.roleTitle,
          phone: item.phoneNumber,
          linkedin: webUrl.safeParse(item.linkedinUrl).data,
          website: webUrl.safeParse(item.agency.website).data,
          type: 'agency_recruiter',
        },
        {
          kind: 'agency',
          reference: String(item.id),
          evidence: 'Email listed on existing agency contact',
        },
      );
      imported++;
    }
    for (const item of contacts) {
      if (!item.email || !this.existingEmail(item.email)) continue;
      await this.discover(
        owner,
        {
          email: normalizeEmail(item.email),
          name: item.name,
          company: item.process.companyName,
          title: item.role,
          phone: item.phone,
          linkedin: webUrl.safeParse(item.linkedIn).data,
          website: webUrl.safeParse(item.process.companyWebsite).data,
          type: 'professional_contact',
        },
        {
          kind: 'process',
          reference: String(item.id),
          evidence: 'Email listed on existing recruitment process contact',
        },
      );
      imported++;
    }
    return { imported };
  }

  private existingEmail(email: string): boolean {
    return usableProfessionalEmail(normalizeEmail(email));
  }

  async discover(
    owner: number,
    candidate: CandidateContact,
    source: ContactSource,
    manager?: IntelligenceManager,
  ): Promise<string> {
    if (!manager)
      return this.db.transaction((transaction) =>
        this.discover(owner, candidate, source, transaction),
      );
    const email = normalizeEmail(candidate.email);
    const { email: _address, ...fields } = candidate;
    const cleaned = Object.fromEntries(
      Object.entries(fields).filter(
        ([, value]) => value != null && value !== '',
      ),
    );
    const [{ id }]: { id: string }[] = await manager.query(
      `INSERT INTO ri_contacts (owner_id, email, details) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (owner_id, email) DO UPDATE SET details =
         EXCLUDED.details || ri_contacts.details ||
         CASE WHEN ri_contacts.details->>'type' = 'professional_contact'
                AND EXCLUDED.details->>'type' IS NOT NULL
              THEN jsonb_build_object('type', EXCLUDED.details->>'type') ELSE '{}'::jsonb END
       RETURNING id`,
      [owner, email, JSON.stringify(cleaned)],
    );
    await manager.query(
      `INSERT INTO ri_contact_sources (owner_id, contact_id, kind, reference, evidence, observed_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, now())) ON CONFLICT DO NOTHING`,
      [
        owner,
        id,
        source.kind,
        source.reference,
        source.evidence,
        source.observedAt ?? null,
      ],
    );
    return id;
  }

  async save(owner: number, candidate: CandidateContact, id?: string) {
    const { email, ...fields } = candidate;
    return this.db.transaction(async (manager) => {
      const [previous] = id
        ? await manager.query(
            `SELECT c.email, EXISTS (
        SELECT 1 FROM ri_contact_sources s WHERE s.owner_id=c.owner_id AND s.contact_id=c.id AND s.kind<>'manual'
      ) OR EXISTS (
        SELECT 1 FROM ri_communications m WHERE m.owner_id=c.owner_id AND m.contact_id=c.id
      ) OR EXISTS (
        SELECT 1 FROM ri_outreach o WHERE o.owner_id=c.owner_id AND o.contact_id=c.id
      ) AS sourced FROM ri_contacts c WHERE c.owner_id=$1 AND c.id=$2 FOR UPDATE`,
            [owner, id],
          )
        : [];
      if (id && !previous) throw new NotFoundException('Contact not found');
      if (id && previous.email !== email) {
        if (previous.sourced)
          throw new ConflictException(
            'Use a separate contact for an updated address to preserve the old address and its communication history.',
          );
        const existing = await manager.query(
          'SELECT 1 FROM ri_contacts WHERE owner_id=$1 AND email=$2',
          [owner, email],
        );
        if (existing.length)
          throw new ConflictException('This email is already in the directory');
        await manager.query(
          'UPDATE ri_contacts SET email=$3 WHERE owner_id=$1 AND id=$2',
          [owner, id, email],
        );
      }
      const [row]: { id: string }[] = await manager.query(
        `INSERT INTO ri_contacts (owner_id, email, details) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (owner_id, email) DO UPDATE SET details = ri_contacts.details || EXCLUDED.details
         WHERE $4::uuid = ri_contacts.id RETURNING id`,
        [owner, email, JSON.stringify(fields), id ?? null],
      );
      if (!row)
        throw new ConflictException('This email is already in the directory');
      await manager.query(
        `INSERT INTO ri_contact_sources (owner_id, contact_id, kind, reference, evidence)
        VALUES ($1, $2, 'manual', 'owner', 'Address entered by the owner') ON CONFLICT DO NOTHING`,
        [owner, row.id],
      );
      return { id: row.id };
    });
  }

  async archiveContact(owner: number, id: string, archived: boolean) {
    await this.contact(owner, id);
    await this.db.query(
      'UPDATE ri_contacts SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE owner_id=$1 AND id=$2',
      [owner, id, archived],
    );
    return { archived };
  }

  async saveOpportunity(
    owner: number,
    item: Opportunity,
    manager = this.db.manager,
  ) {
    const jobRequisition =
      item.kind === 'job'
        ? item.evidence.match(
            /(?:\b(?:req(?:uisition)?|job)\s*(?:id|#|no\.?)\s*[:#]?\s*|משרה\s*(?:מספר\s*|#\s*)?)([A-Z]*[0-9][A-Z0-9-]{3,})\b/i,
          )?.[1]
        : null;
    const key =
      item.company && jobRequisition
        ? [
            'req',
            normalizeCompany(item.company),
            normalizeCompany(item.title),
            jobRequisition.toLowerCase(),
          ].join('|')
        : item.key;

    const urlKey = normalizedUrl(item.url);
    const inserted: { id: string }[] = await manager.query(
      `INSERT INTO ri_opportunities (owner_id,kind,dedup_key,url_key,company,title,location,company_id,
           website,source_url,source_name,gmail_id,evidence,certainty,signal_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT id FROM companies WHERE "normalizedName"=$8),
           $9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        owner,
        item.kind,
        key,
        urlKey,
        item.company,
        item.title,
        item.location ?? null,
        normalizeCompany(item.company),
        item.website ?? null,
        item.url,
        item.sourceName ?? null,
        item.mailId ?? null,
        item.evidence,
        item.certainty ?? null,
        item.signalDate ?? null,
      ],
    );
    if (inserted.length) return;
    await manager.query(
      `UPDATE ri_opportunities SET
         company_id=COALESCE(company_id, (SELECT id FROM companies WHERE "normalizedName"=$5)),
         company=COALESCE(company,$6), location=COALESCE(location,$7), website=COALESCE(website,$8),
         certainty=COALESCE(certainty,$9)
       WHERE id=(
         SELECT id FROM ri_opportunities WHERE owner_id=$1 AND kind=$2
         AND (dedup_key=$3 OR (kind='job' AND url_key=$4))
         ORDER BY (url_key=$4) DESC,discovered_at ASC LIMIT 1
       )`,
      [
        owner,
        item.kind,
        key,
        urlKey,
        normalizeCompany(item.company),
        item.company,
        item.location ?? null,
        item.website ?? null,
        item.certainty ?? null,
      ],
    );
  }

  opportunities(
    owner: number,
    kind: 'job' | 'growth' | undefined,
    offset: number,
    archived: boolean,
  ) {
    return this.db.query(
      `SELECT o.id, o.kind, o.company, o.title, o.location, coalesce(o.website, company.website) AS website,
         o.company_id AS "companyId", o.source_url AS "sourceUrl", o.source_name AS "sourceName",
         o.gmail_id AS "gmailId", o.evidence, o.certainty, o.signal_date AS "signalDate",
         o.discovered_at AS "discoveredAt", o.process_id AS "processId",
         coalesce(associated.contacts, '[]'::jsonb) AS contacts
       FROM ri_opportunities o LEFT JOIN companies company ON company.id = o.company_id
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(to_jsonb(c)) AS contacts FROM (
           SELECT id, email, details->>'name' AS name FROM ri_contacts c
           WHERE c.owner_id = o.owner_id AND c.archived_at IS NULL
             AND lower(regexp_replace(trim(c.details->>'company'), '\\s+', ' ', 'g')) =
                 lower(regexp_replace(trim(o.company), '\\s+', ' ', 'g')) LIMIT 10
         ) c
       ) associated ON true
       WHERE o.owner_id=$1 AND ($2::text IS NULL OR o.kind=$2) AND (o.archived_at IS NOT NULL) = $3
       ORDER BY o.discovered_at DESC,o.id LIMIT 50 OFFSET $4`,
      [owner, kind ?? null, archived, offset],
    );
  }

  async updateOpportunity(
    owner: number,
    id: string,
    patch: { archive?: boolean; processId?: number; createProcess?: boolean },
  ) {
    if (patch.processId)
      await this.app.fork().findOneOrFail(
        Process,
        { id: patch.processId, user: owner },
        {
          failHandler: () =>
            new NotFoundException('Recruitment process not found'),
        },
      );
    return this.db.transaction(async (manager) => {
      const [item]: OpportunityRow[] = await manager.query(
        'SELECT * FROM ri_opportunities WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, id],
      );
      if (!item) throw new NotFoundException('Opportunity not found');
      let processId = patch.processId ?? item.process_id;
      if (patch.createProcess && !processId) {
        if (!item.company)
          throw new ConflictException(
            'A company name is required to create a process',
          );
        const roleTitle =
          item.kind === 'job' ? item.title : 'Exploratory contact';
        const existing = await this.app.fork().findOne(Process, {
          user: owner,
          companyName: item.company,
          roleTitle,
          jobDescriptionUrl: item.source_url,
        });
        const process =
          existing ??
          (await this.processes.create(
            {
              companyName: item.company,
              companyWebsite: item.website ?? undefined,
              roleTitle,
              techStack: '',
              location: item.location ?? '',
              workMode: '',
              currentStage: 'Saved Opportunity',
              source: item.kind === 'job' ? 'Job Watch' : 'Company discovery',
              jobDescriptionUrl: item.source_url,
            },
            owner,
          ));
        processId = process.id;
      }
      await manager.query(
        `UPDATE ri_opportunities SET process_id=$3,
        archived_at=CASE WHEN $4::boolean IS NULL THEN archived_at WHEN $4 THEN now() ELSE NULL END
        WHERE owner_id=$1 AND id=$2`,
        [owner, id, processId, patch.archive ?? null],
      );
      return { processId };
    });
  }

  async daily(owner: number) {
    const [contacts, replies, opportunities] = await Promise.all([
      this.db.query(
        `SELECT id, email, details, discovered_at AS "discoveredAt" FROM ri_contacts
        WHERE owner_id=$1 AND archived_at IS NULL AND discovered_at >= now()-interval '24 hours'
        ORDER BY discovered_at DESC LIMIT 30`,
        [owner],
      ),
      this.db.query(
        `SELECT m.contact_id AS "contactId", m.subject, m.thread_id AS "threadId",
        m.occurred_at AS "occurredAt", c.email, c.details->>'name' AS name
        FROM ri_communications m JOIN ri_contacts c ON c.owner_id=m.owner_id AND c.id=m.contact_id
        WHERE m.owner_id=$1 AND c.archived_at IS NULL AND m.direction='incoming'
          AND m.occurred_at >= now()-interval '24 hours'
          AND EXISTS (SELECT 1 FROM ri_communications outgoing WHERE outgoing.owner_id=m.owner_id
            AND outgoing.contact_id=m.contact_id AND outgoing.direction='outgoing' AND outgoing.occurred_at <= m.occurred_at
            AND (outgoing.thread_id=m.thread_id OR outgoing.thread_id IS NULL OR m.thread_id IS NULL))
        ORDER BY m.occurred_at DESC LIMIT 30`,
        [owner],
      ),
      this.db.query(
        `SELECT id, company, title, kind, source_url AS "sourceUrl" FROM ri_opportunities
        WHERE owner_id=$1 AND archived_at IS NULL AND discovered_at >= now()-interval '24 hours'
        ORDER BY discovered_at DESC LIMIT 30`,
        [owner],
      ),
    ]);
    return { contacts, replies, opportunities };
  }
}

export function normalizeCompany(company: string | null): string {
  return (company ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}
