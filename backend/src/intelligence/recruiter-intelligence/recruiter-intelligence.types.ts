import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { isAllowedResearchUrl } from '../company-intelligence/research-url';

export const contactTypes = [
  'internal_recruiter',
  'agency_recruiter',
  'independent_recruiter',
  'hiring_manager',
  'engineering_manager',
  'team_leader',
  'cto',
  'startup_founder',
  'professional_contact',
  'recruitment_mailbox',
] as const;
export const sourceKinds = [
  'gmail',
  'web',
  'agency',
  'process',
  'manual',
] as const;
export type SourceKind = (typeof sourceKinds)[number];

export const webUrl = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .refine(isAllowedResearchUrl);
const field = z.string().trim().min(1).max(250).nullable().optional();
export const contactFields = z.object({
  name: field,
  company: field,
  title: field,
  type: z.enum(contactTypes).nullable().optional(),
  phone: field,
  linkedin: webUrl.nullable().optional(),
  website: webUrl.nullable().optional(),
  location: field,
  specialization: field,
  notes: z.string().trim().max(4000).nullable().optional(),
});
export const emailAddress = z
  .email()
  .max(254)
  .transform((value) => normalizeEmail(value));
export const manualContact = contactFields.extend({ email: emailAddress });
export type ContactFields = z.infer<typeof contactFields>;
export type CandidateContact = ContactFields & { email: string };
export interface ContactSource {
  kind: SourceKind;
  reference: string;
  evidence: string;
  observedAt?: Date;
}
export interface DirectoryContact extends ContactFields {
  id: string;
  email: string;
  discoveredAt: string;
  firstCommunication: string | null;
  lastCommunication: string | null;
  status: 'new' | 'contacted' | 'replied' | 'archived';
}
export interface Opportunity {
  kind: 'job' | 'growth';
  key: string;
  company: string | null;
  title: string;
  location?: string | null;
  website?: string | null;
  url: string;
  sourceName?: string | null;
  mailId?: string;
  evidence: string;
  certainty?: string | null;
  signalDate?: string | null;
}
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const paths = parsed.error.issues.map(
      ({ path }) => path.join('.') || 'request',
    );
    throw new BadRequestException(
      'Invalid input: ' + [...new Set(paths)].join(', '),
    );
  }
  return parsed.data;
}
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
export function isRecruitmentMailbox(email: string): boolean {
  return /^(?:careers?|jobs?|recruitment|recruiting|hr|talent)(?:[._+-][^@]+)?@/i.test(
    email,
  );
}
export function usableProfessionalEmail(value: string): boolean {
  return (
    emailAddress.safeParse(value).success &&
    !/^(?:no[._-]?reply|do[._-]?not[._-]?reply|mailer[._-]?daemon|postmaster|newsletter|calendar|notifications?|bounce|unsubscribe|listserv|info|support|sales)(?:[._+@-]|$)/i.test(
      value,
    ) &&
    !/@(?:[^@.]+\.)?(?:greenhouse-mail\.io|hire\.lever\.co|ashbyhq\.com|workday\.com|mailchimp\.com|calendar\.google\.com|googlegroups\.com)$/i.test(
      value,
    )
  );
}
export function normalizedUrl(value: string): string {
  const url = new URL(value);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_|^(gclid|fbclid|ref|source)$/i.test(key))
      url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href.replace(/\/$/, '');
}
