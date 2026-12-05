import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProcessesService } from '../../services/processes.service';
import {
  ContactDetail,
  ContactInput,
  CvFile,
  DirectoryContact,
  Discovery,
  Opportunity,
  RecruiterIntelligenceApi,
  RecruiterOverview,
} from '../../services/recruiter-intelligence.service';

import { RecruiterBulkComponent } from './recruiter-bulk.component';
import { RecruiterModalDirective } from './recruiter-modal.directive';

type Tab = 'Contacts' | 'Discovery' | 'Outreach' | 'Opportunities';

@Component({
  selector: 'app-recruiter-intelligence',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    RecruiterBulkComponent,
    RecruiterModalDirective,
  ],
  templateUrl: './recruiter-intelligence.component.html',
  styleUrl: './recruiter-intelligence.component.css',
})
export class RecruiterIntelligenceComponent implements OnInit, OnDestroy {
  private readonly api = inject(RecruiterIntelligenceApi);
  private readonly processesApi = inject(ProcessesService);
  private refreshTimer?: ReturnType<typeof setInterval>;

  readonly tabs: Tab[] = ['Contacts', 'Discovery', 'Outreach', 'Opportunities'];
  readonly types = [
    ['internal_recruiter', 'Internal recruiter'],
    ['agency_recruiter', 'Agency recruiter'],
    ['independent_recruiter', 'Independent recruiter'],
    ['hiring_manager', 'Hiring manager'],
    ['engineering_manager', 'Engineering manager'],
    ['team_leader', 'Team leader'],
    ['cto', 'CTO'],
    ['startup_founder', 'Startup founder'],
    ['professional_contact', 'Professional contact'],
    ['recruitment_mailbox', 'Recruitment mailbox'],
  ];
  readonly sources = ['gmail', 'web', 'agency', 'process', 'manual'];
  readonly statuses = ['new', 'contacted', 'replied', 'archived'];
  readonly editFields: {
    name: Exclude<keyof ContactInput, 'email' | 'type' | 'notes'>;
    label: string;
  }[] = [
    { name: 'name', label: 'Full name' },
    { name: 'company', label: 'Company' },
    { name: 'title', label: 'Job title' },
    { name: 'phone', label: 'Phone' },
    { name: 'linkedin', label: 'LinkedIn URL' },
    { name: 'website', label: 'Company website' },
    { name: 'location', label: 'Location' },
    { name: 'specialization', label: 'Specialization' },
  ];

  tab: Tab = 'Contacts';
  busy = false;
  error = '';
  notice = '';
  filters = { q: '', company: '', type: '', source: '', status: '', offset: 0 };
  contacts: DirectoryContact[] = [];
  totalContacts = 0;
  overview: RecruiterOverview | null = null;
  readonly statCards: {
    key: Exclude<keyof RecruiterOverview, 'bulkLimit' | 'growthOpportunities'>;
    label: string;
  }[] = [
    { key: 'activeContacts', label: 'Active contacts' },
    { key: 'newContacts', label: 'New in 24 hours' },
    { key: 'gmailContacts', label: 'From Gmail' },
    { key: 'webContacts', label: 'From the web' },
    { key: 'emailsSent', label: 'Emails sent' },
    { key: 'repliesReceived', label: 'Replies received' },
    { key: 'jobOpportunities', label: 'Job opportunities' },
  ];
  readonly checked = new Map<string, DirectoryContact>();
  bulkContacts: DirectoryContact[] | null = null;
  latestBulk = false;
  showCvs = false;
  previousDraft: { subject: string; body: string } | null = null;

  get latestWebSuccess() {
    return this.discovery?.web.find(
      (entry) => entry.state.status === 'completed',
    )?.updatedAt;
  }
  get bulkLimit() {
    return this.overview?.bulkLimit ?? 20;
  }
  get allOnPageChecked() {
    const active = this.contacts.filter((item) => item.status !== 'archived');
    return !!active.length && active.every((item) => this.checked.has(item.id));
  }
  get draftEdited() {
    return Boolean(
      (this.subject || this.body) &&
      (!this.previousDraft ||
        this.previousDraft.subject !== this.subject ||
        this.previousDraft.body !== this.body),
    );
  }
  selected: ContactDetail | null = null;
  editing: ContactInput | null = null;
  editId?: string;
  discovery: Discovery | null = null;
  jobs: Opportunity[] = [];
  opportunityKind = '';
  opportunityOffset = 0;
  showArchived = false;
  opportunitiesLoaded = false;
  processes: { id: number; companyName: string; roleTitle: string }[] = [];
  processFor: Record<string, number | null> = {};

  outreachContact: ContactDetail | null = null;
  outreachQuery = '';
  outreachMatches: DirectoryContact[] = [];
  outreachSearched = false;
  language: 'en' | 'he' = 'en';
  subject = '';
  body = '';
  cvId: string | null = null;
  cvs: CvFile[] = [];
  uploadFile: File | null = null;
  sentState: 'ready' | 'sent' | 'uncertain' = 'ready';

  ngOnInit() {
    void this.run(() => this.loadContacts());
    void this.refreshOverview();
    this.refreshTimer = setInterval(() => {
      if (this.tab === 'Discovery' && !this.busy && this.discovery) {
        void this.api
          .discovery()
          .then((status) => {
            this.discovery = status;
            void this.refreshOverview();
          })
          .catch(() => {
            if (this.tab === 'Discovery')
              this.error =
                'Discovery status is temporarily unavailable. Use Refresh to retry.';
          });
      }
    }, 15_000);
  }

  ngOnDestroy() {
    clearInterval(this.refreshTimer);
  }

  async run(
    action: () => Promise<void>,
    fallback = 'The request could not be completed.',
  ) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.notice = '';
    try {
      await action();
    } catch (error) {
      const response = error instanceof HttpErrorResponse ? error.error : null;
      this.error =
        typeof response?.message === 'string' ? response.message : fallback;
    } finally {
      this.busy = false;
    }
  }

  switchTab(tab: Tab) {
    return this.run(async () => {
      this.tab = tab;
      if (tab !== 'Outreach') this.bulkContacts = null;
      if (tab === 'Contacts') await this.loadContacts();
      if (tab === 'Discovery') this.discovery = await this.api.discovery();
      if (tab === 'Outreach') await this.loadCvs(false);
      if (tab === 'Opportunities') await this.loadOpportunities();
    });
  }

  private async loadContacts(): Promise<void> {
    const result = await this.api.contactPage(this.filters);
    if (
      !result.contacts.length &&
      result.total &&
      this.filters.offset >= result.total
    ) {
      this.filters.offset = Math.floor((result.total - 1) / 50) * 50;
      return this.loadContacts();
    }
    this.contacts = result.contacts;
    this.totalContacts = result.total;
  }
  async refreshOverview() {
    try {
      this.overview = await this.api.overview();
    } catch {
      /* Keep the last known counts until the next refresh. */
    }
  }

  sourceLabel(source?: string | null) {
    return (
      (
        {
          gmail: 'Gmail',
          web: 'Web',
          agency: 'Recruitment agency',
          process: 'Existing recruitment process',
          manual: 'Manual',
        } as Record<string, string>
      )[source ?? ''] ?? 'Unavailable'
    );
  }
  toggleContact(contact: DirectoryContact, selected: boolean) {
    if (!selected) this.checked.delete(contact.id);
    else if (this.checked.size < this.bulkLimit)
      this.checked.set(contact.id, contact);
  }
  togglePage(selected: boolean) {
    for (const contact of this.contacts)
      if (contact.status !== 'archived') this.toggleContact(contact, selected);
  }
  openBulk(latest = false) {
    return this.run(async () => {
      await this.loadCvs(false);
      this.latestBulk = latest;
      this.bulkContacts = latest ? [] : Array.from(this.checked.values());
      this.tab = 'Outreach';
    });
  }
  closeBulk() {
    this.bulkContacts = null;
    this.latestBulk = false;
    void this.refreshOverview();
  }
  manageCvs() {
    return this.run(async () => {
      await this.loadCvs(false);
      this.showCvs = true;
    });
  }
  quickDiscovery(kind: 'gmail' | 'web') {
    return this.run(async () => {
      this.tab = 'Discovery';
      this.bulkContacts = null;
      this.discovery = await this.api.discovery();
      if (
        kind === 'gmail' &&
        (!this.discovery.mail.enabled || this.discovery.mail.history)
      )
        return;
      if (kind === 'gmail') await this.api.scanGmail();
      else await this.api.scanWeb();
      this.discovery = await this.api.discovery();
      this.notice =
        kind === 'gmail' ? 'Gmail scan queued.' : 'Web discovery queued.';
    });
  }
  composeQuick() {
    return this.run(async () => {
      this.bulkContacts = null;
      this.tab = 'Outreach';
      await this.loadCvs(false);
      this.focusOutreach();
    });
  }
  private focusOutreach() {
    setTimeout(
      () =>
        document
          .getElementById(
            this.outreachContact ? 'ri-composer' : 'ri-contact-search',
          )
          ?.focus(),
      0,
    );
  }
  closeComposer() {
    this.outreachContact = null;
    this.previousDraft = null;
    this.subject = '';
    this.body = '';
    this.notice = '';
    this.error = '';
    this.focusOutreach();
  }

  searchContacts(offset = 0) {
    return this.run(async () => {
      this.filters.offset = offset;
      await this.loadContacts();
    });
  }
  showContact(id: string) {
    return this.run(async () => {
      this.selected = await this.api.contact(id);
      this.editing = null;
      this.tab = 'Contacts';
    });
  }
  typeLabel(type?: string | null) {
    return this.types.find(([key]) => key === type)?.[1] ?? 'Unspecified';
  }
  edit(contact?: DirectoryContact) {
    this.editId = contact?.id;
    this.editing = contact
      ? {
          email: contact.email,
          type: contact.type,
          name: contact.name,
          company: contact.company,
          title: contact.title,
          phone: contact.phone,
          linkedin: contact.linkedin,
          website: contact.website,
          location: contact.location,
          specialization: contact.specialization,
          notes: contact.notes,
        }
      : { email: '', type: 'professional_contact' };
  }
  save() {
    return this.run(async () => {
      if (!this.editing) return;
      const fields = Object.fromEntries(
        Object.entries(this.editing).map(([key, value]) => [
          key,
          typeof value === 'string' ? value.trim() || null : value,
        ]),
      ) as ContactInput;
      const receipt = await this.api.saveContact(fields, this.editId);
      this.editing = null;
      this.selected = await this.api.contact(receipt.id);
      await this.loadContacts();
      this.notice = 'Contact saved.';
      void this.refreshOverview();
    });
  }
  importExisting() {
    return this.run(async () => {
      const result = await this.api.importContacts();
      void this.refreshOverview();
      await this.loadContacts();
      this.notice =
        'Reviewed ' +
        result.imported +
        ' existing contacts with usable email addresses.';
    });
  }
  archiveContact(contact: DirectoryContact) {
    return this.run(async () => {
      const archived = contact.status !== 'archived';
      await this.api.archiveContact(contact.id, archived);
      if (archived) this.checked.delete(contact.id);
      if (this.selected?.id === contact.id)
        this.selected = await this.api.contact(contact.id);
      await this.loadContacts();
      void this.refreshOverview();
      this.notice = archived ? 'Contact archived.' : 'Contact restored.';
    });
  }

  refreshDiscovery() {
    return this.run(async () => {
      this.discovery = await this.api.discovery();
    });
  }
  startScan(kind: 'gmail' | 'web') {
    return this.run(async () => {
      if (kind === 'gmail') await this.api.scanGmail();
      else await this.api.scanWeb();
      this.discovery = await this.api.discovery();
      this.notice =
        kind === 'gmail'
          ? 'Gmail scan queued. Progress updates here.'
          : 'Web discovery queued.';
    });
  }
  private async loadOpportunities() {
    this.jobs = await this.api.opportunities(
      this.opportunityKind,
      this.opportunityOffset,
      this.showArchived,
    );
    this.opportunitiesLoaded = true;
    void this.refreshOverview();
  }
  filterOpportunities(offset = 0) {
    return this.run(async () => {
      this.opportunityOffset = offset;
      await this.loadOpportunities();
    });
  }
  openOpportunities(kind: '' | 'job' | 'growth') {
    this.opportunityKind = kind;
    this.opportunityOffset = 0;
    return this.switchTab('Opportunities');
  }
  loadProcesses() {
    return this.run(async () => {
      this.processes = await firstValueFrom(this.processesApi.getAll());
    });
  }
  opportunity(item: Opportunity, action: 'create' | 'link' | 'archive') {
    return this.run(async () => {
      const processId = this.processFor[item.id];
      if (action === 'link' && !processId) return;
      const patch =
        action === 'archive'
          ? { archive: !this.showArchived }
          : action === 'create'
            ? { createProcess: true as const }
            : { processId: processId! };
      await this.api.updateOpportunity(item.id, patch);
      await this.loadOpportunities();
      this.notice =
        action === 'archive'
          ? this.showArchived
            ? 'Opportunity restored.'
            : 'Opportunity dismissed.'
          : 'Recruitment process linked.';
    });
  }

  async openOutreach(id: string) {
    return this.run(async () => {
      this.outreachContact = await this.api.contact(id);
      this.bulkContacts = null;
      this.selected = null;
      this.previousDraft = null;
      this.subject = '';
      this.body = '';
      this.sentState = 'ready';
      this.tab = 'Outreach';
      await this.loadCvs(true);
      this.focusOutreach();
    });
  }
  outreachSearch() {
    return this.run(async () => {
      this.outreachMatches = await this.api.contacts({
        q: this.outreachQuery,
        offset: 0,
      });
      this.outreachSearched = true;
    });
  }
  private async loadCvs(selectDefault: boolean) {
    this.cvs = await this.api.cvs();
    if (selectDefault)
      this.cvId = this.cvs.find((file) => file.isDefault)?.id ?? null;
    else if (this.cvId && !this.cvs.some((file) => file.id === this.cvId))
      this.cvId = null;
  }
  pickCv(event: Event) {
    this.uploadFile = (event.target as HTMLInputElement).files?.[0] ?? null;
  }
  upload(input: HTMLInputElement) {
    return this.run(async () => {
      if (!this.uploadFile) return;
      const hadNoFiles = !this.cvs.length;
      await this.api.uploadCv(this.uploadFile);
      this.uploadFile = null;
      input.value = '';
      await this.loadCvs(false);
      if (hadNoFiles && this.outreachContact)
        this.cvId = this.cvs.find((file) => file.isDefault)?.id ?? null;
      this.notice = 'CV saved privately.';
    });
  }
  cvAction(file: CvFile, action: 'download' | 'delete' | 'default') {
    if (action === 'delete' && !window.confirm('Delete this saved CV?')) return;
    return this.run(async () => {
      if (action === 'download') {
        const blob = await this.api.downloadCv(file.id);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = file.filename;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      if (action === 'delete') await this.api.deleteCv(file.id);
      else await this.api.defaultCv(file.id);
      await this.loadCvs(false);
      this.notice = action === 'delete' ? 'CV deleted.' : 'Default CV updated.';
    });
  }

  generate() {
    if (
      this.draftEdited &&
      !window.confirm(
        'Regenerating replaces your edited subject and message. Continue?',
      )
    )
      return;
    return this.run(
      () => this.loadDraft(),
      'Draft generation could not be completed. Your existing subject and message are unchanged.',
    );
  }

  private async loadDraft() {
    if (!this.outreachContact || this.sentState !== 'ready') return;
    const draft = await this.api.draft(
      this.outreachContact.id,
      this.language,
      this.cvId,
      this.subject || this.body
        ? { subject: this.subject, body: this.body }
        : undefined,
    );
    this.subject = draft.subject;
    this.body = draft.body;
    this.previousDraft = { subject: draft.subject, body: draft.body };
    this.notice = 'Draft ready to review. It has not been sent.';
  }

  showSourceContacts(source: 'gmail' | 'web') {
    this.filters = {
      q: '',
      company: '',
      type: '',
      source,
      status: '',
      offset: 0,
    };
    return this.switchTab('Contacts');
  }

  send() {
    if (
      this.busy ||
      this.sentState !== 'ready' ||
      !this.outreachContact ||
      !this.subject.trim() ||
      !this.body.trim()
    )
      return;
    const contact = this.outreachContact;
    const approved = {
      subject: this.subject,
      body: this.body,
      cvId: this.cvId,
    };
    return this.run(async () => {
      let receipt;
      try {
        receipt = await this.api.send(
          contact.id,
          contact.email,
          approved.subject,
          approved.body,
          approved.cvId,
        );
      } catch (error) {
        if (
          !(error instanceof HttpErrorResponse) ||
          [0, 500, 503, 504].includes(error.status)
        ) {
          this.sentState = 'uncertain';
          this.error =
            'Delivery could not be confirmed. Check Gmail Sent and the contact history before sending again.';
          return;
        }
        throw error;
      }
      this.sentState = receipt.state === 'sent' ? 'sent' : 'uncertain';
      if (this.sentState === 'sent')
        this.notice = 'Gmail accepted the message.';
      else
        this.error =
          'Delivery is unconfirmed. Check Gmail Sent before sending again.';
      void this.refreshOverview();
      // A history fetch error cannot change the established send outcome.
      try {
        this.outreachContact = await this.api.contact(contact.id);
      } catch {
        /* Refresh history by reopening the contact. */
      }
    });
  }

  gmailLink(id: string | null): string | null {
    return id && /^[a-z0-9_-]+$/i.test(id)
      ? 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(id)
      : null;
  }
}
