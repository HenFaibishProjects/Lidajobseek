import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';

export interface ContactInput {
  email: string;
  name?: string | null;
  company?: string | null;
  title?: string | null;
  type?: string | null;
  phone?: string | null;
  linkedin?: string | null;
  website?: string | null;
  location?: string | null;
  specialization?: string | null;
  notes?: string | null;
}
export interface DirectoryContact extends ContactInput {
  primarySource?: string | null;
  id: string;
  status: 'new' | 'contacted' | 'replied' | 'archived';
  firstCommunication: string | null;
  lastCommunication: string | null;
  discoveredAt: string;
}
interface Communication {
  gmailId: string;
  threadId: string | null;
  direction: 'incoming' | 'outgoing';
  subject: string;
  occurredAt: string;
}
export interface ContactDetail extends DirectoryContact {
  sources: {
    kind: string;
    reference: string;
    evidence: string;
    observedAt: string;
  }[];
  history: Communication[];
  alternateAddresses: { id: string; email: string }[];
  attempts: (SendReceipt & {
    recipient: string;
    subject: string;
    attachmentName: string | null;
    createdAt: string;
  })[];
  relatedProcesses: number[];
  relatedAgencies: { id: number; name: string }[];
}
export interface CvFile {
  id: string;
  filename: string;
  isDefault: boolean;
  bytes: number;
}
export interface Opportunity {
  id: string;
  kind: 'job' | 'growth';
  company: string | null;
  title: string;
  location: string | null;
  website: string | null;
  companyId: string | null;
  sourceUrl: string;
  sourceName: string;
  gmailId: string | null;
  evidence: string;
  certainty: string | null;
  signalDate: string | null;
  discoveredAt: string;
  processId: number | null;
  contacts: { id: string; email: string; name: string | null }[];
}
interface Scan {
  finished: boolean;
  scanned: number;
  queued: number;
  failed: number;
  contacts: number;
  jobs: number;
}
export interface Discovery {
  mail: {
    lastSuccessfulAt?: string | null;
    enabled: boolean;
    history: Scan | null;
    live: Scan | null;
  };
  web: {
    stream: string;
    state: {
      status: string;
      contacts?: number;
      companies?: number;
      sources?: number;
      failures?: number;
    };
    updatedAt: string;
  }[];
  daily: {
    contacts: {
      id: string;
      email: string;
      details: ContactInput;
      discoveredAt: string;
    }[];
    replies: {
      contactId: string;
      subject: string;
      threadId: string | null;
      occurredAt: string;
      email: string;
      name: string | null;
    }[];
    opportunities: Pick<
      Opportunity,
      'id' | 'company' | 'title' | 'sourceUrl' | 'kind'
    >[];
  };
}
export interface Draft {
  subject: string;
  body: string;
  recipient: string;
}
export interface SendReceipt {
  id: string;
  state: 'sending' | 'sent' | 'uncertain' | 'failed';
  gmailId: string | null;
  threadId: string | null;
}

export interface RecruiterOverview {
  activeContacts: number;
  newContacts: number;
  gmailContacts: number;
  webContacts: number;
  emailsSent: number;
  repliesReceived: number;
  jobOpportunities: number;
  growthOpportunities: number;
  bulkLimit: number;
}
export interface BulkApproved {
  contactId: string;
  recipient: string;
  subject: string;
  body: string;
  cvId: string | null;
}
export interface BulkOperation {
  id: string;
  createdAt: string;
  cancelledAt: string | null;
  stop?: boolean;
  recipients: {
    contactId: string;
    recipient: string;
    name: string | null;
    company: string | null;
    subject: string;
    cvName: string | null;
    error: string | null;
    attempts: number;
    state:
      | 'pending'
      | 'sending'
      | 'sent'
      | 'failed'
      | 'uncertain'
      | 'cancelled';
  }[];
}

@Injectable({ providedIn: 'root' })
export class RecruiterIntelligenceApi {
  private readonly http = inject(HttpClient);
  private readonly root = environment.apiUrl + '/api/intelligence/recruiters';

  private params(input: Record<string, string | number | boolean>) {
    return new HttpParams({
      fromObject: Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== ''),
      ),
    });
  }
  contacts(filters: Record<string, string | number>) {
    return firstValueFrom(
      this.http.get<DirectoryContact[]>(this.root + '/contacts', {
        params: this.params(filters),
      }),
    );
  }
  overview() {
    return firstValueFrom(
      this.http.get<RecruiterOverview>(this.root + '/overview'),
    );
  }
  contactPage(filters: Record<string, string | number>) {
    return firstValueFrom(
      this.http.get<{ contacts: DirectoryContact[]; total: number }>(
        this.root + '/contacts/page',
        { params: this.params(filters) },
      ),
    );
  }
  bulkLatest() {
    return firstValueFrom(
      this.http.get<BulkOperation | null>(this.root + '/bulk/latest'),
    );
  }
  bulkStatus(id: string) {
    return firstValueFrom(
      this.http.get<BulkOperation>(this.root + '/bulk/' + id),
    );
  }
  approveBulk(id: string, recipients: BulkApproved[]) {
    return firstValueFrom(
      this.http.post<BulkOperation>(this.root + '/bulk', {
        id,
        recipients,
        approved: true,
      }),
    );
  }
  submitBulk(id: string, contactId: string, retry: boolean) {
    return firstValueFrom(
      this.http.post<BulkOperation>(
        this.root + '/bulk/' + id + '/recipients/' + contactId + '/send',
        { requestId: crypto.randomUUID(), retry, approved: true },
      ),
    );
  }
  cancelBulk(id: string) {
    return firstValueFrom(
      this.http.post<BulkOperation>(this.root + '/bulk/' + id + '/cancel', {}),
    );
  }
  contact(id: string) {
    return firstValueFrom(
      this.http.get<ContactDetail>(this.root + '/contacts/' + id),
    );
  }
  saveContact(input: ContactInput, id?: string) {
    return firstValueFrom(
      id
        ? this.http.patch<{ id: string }>(this.root + '/contacts/' + id, input)
        : this.http.post<{ id: string }>(this.root + '/contacts', input),
    );
  }
  archiveContact(id: string, archived: boolean) {
    return firstValueFrom(
      this.http.patch(this.root + '/contacts/' + id + '/archive', { archived }),
    );
  }
  importContacts() {
    return firstValueFrom(
      this.http.post<{ imported: number }>(
        this.root + '/contacts/import-existing',
        {},
      ),
    );
  }
  discovery() {
    return firstValueFrom(this.http.get<Discovery>(this.root + '/discovery'));
  }
  scanGmail() {
    return firstValueFrom(this.http.post(this.root + '/discovery/gmail', {}));
  }
  scanWeb() {
    return firstValueFrom(this.http.post(this.root + '/discovery/web', {}));
  }
  opportunities(kind = '', offset = 0, archived = false) {
    return firstValueFrom(
      this.http.get<Opportunity[]>(this.root + '/opportunities', {
        params: this.params({ kind, offset, archived }),
      }),
    );
  }
  updateOpportunity(
    id: string,
    patch: { archive?: boolean; processId?: number; createProcess?: true },
  ) {
    return firstValueFrom(
      this.http.patch<{ processId: number | null }>(
        this.root + '/opportunities/' + id,
        patch,
      ),
    );
  }
  draft(
    id: string,
    language: 'en' | 'he',
    cvId: string | null,
    previousDraft?: { subject: string; body: string },
  ) {
    return firstValueFrom(
      this.http.post<Draft>(this.root + '/contacts/' + id + '/draft', {
        language,
        cvId,
        previousDraft,
      }),
    );
  }
  send(
    id: string,
    recipient: string,
    subject: string,
    body: string,
    cvId: string | null,
  ) {
    return firstValueFrom(
      this.http.post<SendReceipt>(this.root + '/contacts/' + id + '/send', {
        subject,
        body,
        cvId,
        approved: true,
        recipient,
      }),
    );
  }
  cvs() {
    return firstValueFrom(this.http.get<CvFile[]>(this.root + '/cvs'));
  }
  uploadCv(file: File) {
    const data = new FormData();
    data.set('cv', file, file.name);
    return firstValueFrom(this.http.post(this.root + '/cvs', data));
  }
  downloadCv(id: string) {
    return firstValueFrom(
      this.http.get(this.root + '/cvs/' + id, { responseType: 'blob' }),
    );
  }
  defaultCv(id: string) {
    return firstValueFrom(
      this.http.patch(this.root + '/cvs/' + id + '/default', {}),
    );
  }
  deleteCv(id: string) {
    return firstValueFrom(this.http.delete(this.root + '/cvs/' + id));
  }
}
