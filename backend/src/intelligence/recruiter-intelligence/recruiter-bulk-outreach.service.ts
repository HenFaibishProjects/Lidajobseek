import {
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecruiterDirectoryService } from './recruiter-directory.service';
import { RecruiterOutreachService } from './recruiter-outreach.service';

interface ApprovedRecipient {
  contactId: string;
  recipient: string;
  subject: string;
  body: string;
  cvId: string | null;
}
interface RecipientRow {
  contact_id: string;
  recipient: string;
  subject: string;
  body: string;
  cv_id: string | null;
}

@Injectable()
export class RecruiterBulkOutreachService {
  constructor(
    private readonly config: ConfigService,
    private readonly directory: RecruiterDirectoryService,
    private readonly outreach: RecruiterOutreachService,
  ) {}

  get limit(): number {
    const value = Number(
      this.config.get('RECRUITER_BULK_OUTREACH_LIMIT') ?? 20,
    );
    return Number.isInteger(value) && value >= 1 && value <= 50 ? value : 20;
  }

  async approve(owner: number, id: string, recipients: ApprovedRecipient[]) {
    if (recipients.length > this.limit)
      throw new ConflictException('Recipient limit: ' + this.limit);
    if (
      new Set(recipients.map((item) => item.contactId)).size !==
        recipients.length ||
      new Set(recipients.map((item) => item.recipient)).size !==
        recipients.length
    ) {
      throw new ConflictException(
        'A recipient can appear only once in an operation.',
      );
    }
    await this.directory.db.transaction(async (manager) => {
      const created = await manager.query(
        'INSERT INTO ri_bulk_operations (owner_id,id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id',
        [owner, id],
      );
      if (!created.length) return;
      const contacts: {
        id: string;
        email: string;
        archived_at: string | null;
      }[] = await manager.query(
        'SELECT id,email,archived_at FROM ri_contacts WHERE owner_id=$1 AND id=ANY($2::uuid[])',
        [owner, recipients.map((recipient) => recipient.contactId)],
      );
      const byId = new Map(contacts.map((contact) => [contact.id, contact]));
      const cvs: { id: string; filename: string }[] = await manager.query(
        'SELECT id, filename FROM ri_cv WHERE owner_id=$1',
        [owner],
      );
      const files = new Map(cvs.map((file) => [file.id, file.filename]));
      for (const [position, item] of recipients.entries()) {
        const contact = byId.get(item.contactId);
        if (
          !contact ||
          contact.archived_at ||
          contact.email !== item.recipient
        ) {
          throw new ConflictException(
            'A contact or address changed. Refresh the review before approving.',
          );
        }
        if (item.cvId && !files.has(item.cvId))
          throw new ConflictException('A selected CV is no longer available.');
        await manager.query(
          `INSERT INTO ri_bulk_recipients (owner_id,operation_id,contact_id,recipient,subject,body,cv_id,cv_name,position)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            owner,
            id,
            item.contactId,
            item.recipient,
            item.subject,
            item.body,
            item.cvId,
            item.cvId ? files.get(item.cvId) : null,
            position,
          ],
        );
      }
    });
    return this.get(owner, id);
  }

  async recent(owner: number) {
    const [row] = await this.directory.db.query(
      'SELECT id FROM ri_bulk_operations WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 1',
      [owner],
    );
    return row ? this.get(owner, row.id) : null;
  }

  async get(owner: number, id: string) {
    const [operation] = await this.directory.db.query(
      'SELECT id, created_at AS "createdAt", cancelled_at AS "cancelledAt" FROM ri_bulk_operations WHERE owner_id=$1 AND id=$2',
      [owner, id],
    );
    if (!operation)
      throw new NotFoundException('Outreach operation not found.');
    const recipients = await this.directory.db.query(
      `SELECT r.contact_id AS "contactId", r.recipient, r.subject, r.cv_name AS "cvName", r.error, r.attempts,
          c.details->>'name' AS name, c.details->>'company' AS company,
          CASE WHEN r.state='sending' AND r.updated_at < now()-interval '3 minutes' THEN 'uncertain' ELSE r.state END AS state
       FROM ri_bulk_recipients r JOIN ri_contacts c ON c.owner_id=r.owner_id AND c.id=r.contact_id
       WHERE r.owner_id=$1 AND r.operation_id=$2 ORDER BY r.position`,
      [owner, id],
    );
    return { ...operation, recipients };
  }

  async cancel(owner: number, id: string) {
    await this.directory.db.transaction(async (manager) => {
      await manager.query(
        'UPDATE ri_bulk_operations SET cancelled_at=COALESCE(cancelled_at,now()) WHERE owner_id=$1 AND id=$2',
        [owner, id],
      );
      await manager.query(
        `UPDATE ri_bulk_recipients SET state='cancelled', body=NULL, updated_at=now()
         WHERE owner_id=$1 AND operation_id=$2 AND state='pending'`,
        [owner, id],
      );
    });
    return this.get(owner, id);
  }

  async submit(
    owner: number,
    id: string,
    contactId: string,
    requestId: string,
    retry: boolean,
  ) {
    const item = await this.directory.db.transaction(async (manager) => {
      const [batch] = await manager.query(
        'SELECT cancelled_at FROM ri_bulk_operations WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [owner, id],
      );
      if (!batch) throw new NotFoundException('Outreach operation not found.');
      if (batch.cancelled_at && !retry) return null;
      const [active] = await manager.query(
        `SELECT 1 FROM ri_bulk_recipients WHERE owner_id=$1 AND operation_id=$2 AND state='sending' AND updated_at >= now()-interval '3 minutes'`,
        [owner, id],
      );
      if (active) return null;
      const [claim]: RecipientRow[] = await manager.query(
        `WITH claimed AS (
           UPDATE ri_bulk_recipients SET state='sending', attempts=attempts+1,
             request_id=$4, updated_at=now(), error=NULL
           WHERE owner_id=$1 AND operation_id=$2 AND contact_id=$3 AND state=$5
             AND NOT EXISTS (SELECT 1 FROM ri_bulk_attempts a WHERE a.owner_id=$1 AND a.operation_id=$2
                 AND a.contact_id=$3 AND a.request_id=$4::uuid)
           RETURNING contact_id,recipient,subject,body,cv_id
         ) SELECT * FROM claimed`,
        [owner, id, contactId, requestId, retry ? 'failed' : 'pending'],
      );
      if (claim)
        await manager.query(
          'INSERT INTO ri_bulk_attempts (owner_id,operation_id,contact_id,request_id) VALUES ($1,$2,$3,$4)',
          [owner, id, contactId, requestId],
        );
      return claim ?? null;
    });
    if (!item) return this.get(owner, id);

    let state: 'sent' | 'failed' | 'uncertain' = 'uncertain';
    let message: string | null = null;
    let stop = false;
    try {
      const result = await this.outreach.send(owner, item.contact_id, {
        recipient: item.recipient,
        subject: item.subject,
        body: item.body,
        cvId: item.cv_id,
      });
      if (result.state === 'sent') state = 'sent';
      else {
        message =
          'Gmail delivery was not confirmed. Verify Gmail Sent before sending again.';
        stop = true;
      }
    } catch (error) {
      if (
        error instanceof HttpException &&
        [400, 404, 409, 502, 503].includes(error.getStatus())
      ) {
        state = 'failed';
        message = error.message;
        stop = /HTTP 429|authorization|permission|gmail\.send|HTTP 401/i.test(
          message,
        );
      } else {
        message =
          'Delivery could not be confirmed. Verify Gmail Sent before sending again.';
        stop = true;
      }
    }
    await this.directory.db.transaction(async (manager) => {
      await manager.query(
        `UPDATE ri_bulk_recipients SET state=$5, error=$6, updated_at=now(),
         body=CASE WHEN $5='failed' THEN body ELSE NULL END
       WHERE owner_id=$1 AND operation_id=$2 AND contact_id=$3 AND request_id=$4 AND state='sending'`,
        [owner, id, contactId, requestId, state, message],
      );
      await manager.query(
        `UPDATE ri_bulk_attempts SET state=$5,error=$6,finished_at=now()
       WHERE owner_id=$1 AND operation_id=$2 AND contact_id=$3 AND request_id=$4`,
        [owner, id, contactId, requestId, state, message],
      );
    });
    return { ...(await this.get(owner, id)), stop };
  }
}
