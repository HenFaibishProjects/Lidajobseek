import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  BulkApproved,
  BulkOperation,
  CvFile,
  DirectoryContact,
  RecruiterIntelligenceApi,
} from '../../services/recruiter-intelligence.service';

interface ReviewDraft {
  contact: DirectoryContact;
  included: boolean;
  subject: string;
  body: string;
  cvOverride: string | null | undefined;
  state: 'new' | 'working' | 'ready' | 'failed';
  error?: string;
}

@Component({
  selector: 'app-recruiter-bulk',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './recruiter-bulk.component.html',
  styleUrls: [
    './recruiter-intelligence.component.css',
    './recruiter-bulk.component.css',
  ],
})
export class RecruiterBulkComponent implements OnInit, OnDestroy {
  @Input({ required: true }) contacts: DirectoryContact[] = [];
  @Input({ required: true }) cvs: CvFile[] = [];
  @Input() limit = 20;
  @Input() showLatest = false;
  @Output() closed = new EventEmitter<void>();
  @Output() progressChanged = new EventEmitter<void>();

  private readonly api = inject(RecruiterIntelligenceApi);
  private stopped = false;
  private destroyed = false;
  private poll?: ReturnType<typeof setTimeout>;
  drafts: ReviewDraft[] = [];
  commonCv: string | null = null;
  language: 'en' | 'he' = 'en';
  generating = false;
  sending = false;
  cancelling = false;
  loading = false;
  error = '';
  approved: BulkApproved[] | null = null;
  approvalId: string | null = null;
  operation: BulkOperation | null = null;

  ngOnInit() {
    this.commonCv = this.cvs.find((file) => file.isDefault)?.id ?? null;
    this.drafts = this.contacts.map((contact) => ({
      contact,
      included: true,
      subject: '',
      body: '',
      cvOverride: undefined,
      state: 'new',
    }));
    if (this.showLatest) void this.loadLatest();
  }
  ngOnDestroy() {
    this.destroyed = true;
    this.stopped = true;
    clearTimeout(this.poll);
  }

  get ready() {
    return this.drafts.filter(
      (row) =>
        row.included &&
        row.state !== 'working' &&
        row.subject.trim() &&
        row.body.trim(),
    );
  }
  get generated() {
    return this.drafts.filter(
      (row) => row.state === 'ready' || row.state === 'failed',
    ).length;
  }
  get pending() {
    return this.count('pending');
  }
  get approvalAttachments() {
    const counts = new Map<string, number>();
    for (const row of this.approved ?? []) {
      const name = this.cvName(row.cvId);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count }));
  }
  count(state: string) {
    return (
      this.operation?.recipients.filter((row) => row.state === state).length ??
      0
    );
  }
  cvName(id: string | null) {
    return id
      ? (this.cvs.find((file) => file.id === id)?.filename ?? 'Unavailable CV')
      : 'No attachment';
  }
  chosenCv(row: ReviewDraft) {
    return row.cvOverride === undefined ? this.commonCv : row.cvOverride;
  }
  remove(row: ReviewDraft) {
    this.drafts = this.drafts.filter((item) => item !== row);
  }

  async generateAll() {
    const queue = this.drafts.filter(
      (row) => row.included && row.state === 'new',
    );
    if (!queue.length || this.generating) return;
    this.generating = true;
    try {
      await Promise.all(
        Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length && !this.destroyed)
            await this.generateOne(queue.shift()!);
        }),
      );
    } finally {
      this.generating = false;
    }
  }

  async generateOne(row: ReviewDraft, replace = false) {
    if (row.state === 'working') return;
    if (
      replace &&
      (row.subject || row.body) &&
      !window.confirm(
        'Replace the current subject and message for this recipient?',
      )
    )
      return;
    const previous =
      row.subject || row.body
        ? { subject: row.subject, body: row.body }
        : undefined;
    row.error = undefined;
    row.state = 'working';
    try {
      const draft = await this.api.draft(
        row.contact.id,
        this.language,
        this.chosenCv(row),
        previous,
      );
      row.subject = draft.subject;
      row.body = draft.body;
      row.state = 'ready';
    } catch (error) {
      row.state = 'failed';
      row.error = this.message(
        error,
        'Could not generate a draft. Retry or edit manually.',
      );
    }
  }

  reviewApproval() {
    if (this.generating || this.drafts.some((row) => row.state === 'working'))
      return;
    this.error = '';
    if (
      this.drafts.some(
        (row) => row.included && (!row.subject.trim() || !row.body.trim()),
      )
    ) {
      this.error =
        'Complete or exclude every included recipient before approving.';
      return;
    }
    this.approved = this.ready.map((row) => ({
      contactId: row.contact.id,
      recipient: row.contact.email,
      subject: row.subject,
      body: row.body,
      cvId: this.chosenCv(row),
    }));
    this.approvalId = crypto.randomUUID();
  }

  async confirmSend() {
    if (
      !this.approved?.length ||
      !this.approvalId ||
      this.sending ||
      this.operation
    )
      return;
    this.sending = true;
    this.error = '';
    try {
      const operation = await this.api.approveBulk(
        this.approvalId,
        this.approved,
      );
      this.operation = operation;
      this.approved = null;
      if (this.stopped && !this.destroyed) await this.cancelPending();
      for (const row of operation.recipients) {
        if (this.stopped || this.destroyed || row.state !== 'pending') break;
        const result = await this.api.submitBulk(
          operation.id,
          row.contactId,
          false,
        );
        this.operation = result;
        if (
          result.stop ||
          result.cancelledAt ||
          result.recipients.some((item) => item.state === 'sending')
        ) {
          if (!result.cancelledAt && !this.stopped)
            this.error =
              'Sending paused. Review the results before starting another operation.';
          break;
        }
      }
    } catch (error) {
      this.error = this.message(
        error,
        'Sending stopped because the request could not be confirmed. Check the results and Gmail Sent.',
      );
      await this.checkProgress();
    } finally {
      this.sending = false;
      this.scheduleProgress();
      this.progressChanged.emit();
    }
  }

  async cancelPending() {
    this.stopped = true;
    if (!this.operation || this.cancelling) return;
    this.cancelling = true;
    try {
      this.operation = await this.api.cancelBulk(this.operation.id);
    } catch (error) {
      this.error = this.message(
        error,
        'Sending stopped locally. Refresh the operation before cancelling again.',
      );
    } finally {
      this.cancelling = false;
    }
  }

  async retry(contactId: string) {
    if (!this.operation || this.sending || this.count('sending')) return;
    if (
      !window.confirm(
        'Retry this confirmed failed send using its previously approved content and attachment?',
      )
    )
      return;
    this.sending = true;
    this.error = '';
    try {
      this.operation = await this.api.submitBulk(
        this.operation.id,
        contactId,
        true,
      );
    } catch (error) {
      this.error = this.message(
        error,
        'The retry outcome is unconfirmed. Check Gmail Sent.',
      );
      await this.checkProgress();
    } finally {
      this.sending = false;
      this.scheduleProgress();
      this.progressChanged.emit();
    }
  }

  async checkProgress() {
    const id = this.operation?.id ?? this.approvalId;
    if (!id) return;
    try {
      this.operation = await this.api.bulkStatus(id);
    } catch {
      /* Keep the last persisted results already displayed. */
    }
  }

  private async loadLatest() {
    this.loading = true;
    try {
      this.operation = await this.api.bulkLatest();
    } catch (error) {
      this.error = this.message(
        error,
        'Could not load previous outreach results.',
      );
    } finally {
      this.loading = false;
      this.scheduleProgress();
    }
  }

  private scheduleProgress() {
    clearTimeout(this.poll);
    if (this.destroyed || !this.count('sending')) return;
    this.poll = setTimeout(async () => {
      await this.checkProgress();
      this.scheduleProgress();
    }, 8000);
  }

  private message(error: unknown, fallback: string) {
    return error instanceof HttpErrorResponse &&
      typeof error.error?.message === 'string'
      ? error.error.message
      : fallback;
  }
}
