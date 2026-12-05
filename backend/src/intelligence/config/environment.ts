import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const dayMs = 86_400_000;
const recoveryDate = z.preprocess(
  (value) => typeof value === 'string' && !value.trim() ? undefined : value,
  z.union([z.iso.date(), z.iso.datetime({ precision: 0 })]).optional(),
);
const optionalKey = z.string().trim().optional();
const optionalModel = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  z.string().trim().min(1).optional(),
);

export const DEFAULT_RECRUITER_RESEARCH_PROVIDER = 'deepseek' as const;
export const DEFAULT_RECRUITER_RESEARCH_MODEL = 'deepseek-flash';
export const DEFAULT_RECRUITER_DECISION_PROVIDER = 'openai' as const;
export const DEFAULT_RECRUITER_DECISION_MODEL = 'gpt-6-luna';
const optionalSetting = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  z.string().trim().min(1).optional(),
);
const optionalEmail = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  z.email().optional(),
);

export const environmentSchema = z
  .object({
    PORT: port.default(3000),
    INTELLIGENCE_DB_HOST: z.string().min(1),
    INTELLIGENCE_DB_PORT: port.default(5432),
    INTELLIGENCE_DB_USERNAME: z.string().min(1),
    INTELLIGENCE_DB_PASSWORD: z.string().min(1),
    INTELLIGENCE_DB_DATABASE: z.string().min(1),
    INTELLIGENCE_DB_SCHEMA: z
      .string()
      .trim()
      .regex(
        /^[a-z_][a-z0-9_]*$/,
        'INTELLIGENCE_DB_SCHEMA must be a lowercase PostgreSQL identifier',
      )
      .default('public'),
    INTELLIGENCE_DB_SSL: z.preprocess(
      (value) => (value === '' || value === undefined ? true : value),
      z.union([
        z.boolean(),
        z.enum(['true', 'false']).transform((value) => value === 'true'),
      ]),
    ),
    INTELLIGENCE_ALLOWED_EMAIL: optionalEmail,
    RECRUITER_GMAIL_POLLING_ENABLED: z.preprocess(
      (value) => (value === '' || value === undefined ? false : value),
      z.union([
        z.boolean(),
        z.enum(['true', 'false']).transform((value) => value === 'true'),
      ]),
    ),
    RECRUITER_GMAIL_RECOVERY_FROM: recoveryDate,
    RECRUITER_GMAIL_RECOVERY_TO: recoveryDate,
    GOOGLE_CLIENT_ID: optionalSetting,
    GOOGLE_CLIENT_SECRET: optionalSetting,
    GOOGLE_REFRESH_TOKEN: optionalSetting,
    TAVILY_API_KEY: optionalKey,
    FIRECRAWL_API_KEY: optionalKey,
    OPENAI_API_KEY: optionalKey,
    OPENAI_MODEL: optionalModel.transform((model) => model ?? 'gpt-6.1-sol'),
    RECRUITER_DECISION_PROVIDER: z
      .enum(['openai', 'deepseek'])
      .default(DEFAULT_RECRUITER_DECISION_PROVIDER),
    RECRUITER_DECISION_MODEL: optionalModel,
    RECRUITER_NOTIFICATION_TO: optionalEmail,
    RECRUITER_NOTIFICATION_FROM: optionalEmail,
    SMTP_HOST: optionalSetting,
    SMTP_PORT: port.default(587),
    SMTP_SECURE: z.preprocess(
      (value) => (value === '' || value === undefined ? false : value),
      z.union([
        z.boolean(),
        z.enum(['true', 'false']).transform((value) => value === 'true'),
      ]),
    ),
    SMTP_USER: optionalSetting,
    SMTP_PASSWORD: optionalSetting,
    SMTP_PASS: optionalSetting,
    APP_BASE_URL: optionalSetting.refine((value) => {
      if (!value) return true;
      try {
        const url = new URL(value);
        return (
          ['https:', 'http:'].includes(url.protocol) &&
          !url.username &&
          !url.password
        );
      } catch {
        return false;
      }
    }, 'APP_BASE_URL must be an HTTP(S) URL without credentials'),
    RECRUITER_CHEAP_PROVIDER: z.enum(['openai', 'deepseek']).default('openai'),
    RECRUITER_CHEAP_MODEL: optionalModel.transform(
      (value) => value ?? 'gpt-6-luna',
    ),
    RECRUITER_ANALYSIS_PROVIDER: z
      .enum(['openai', 'deepseek'])
      .default('openai'),
    RECRUITER_ANALYSIS_MODEL: optionalModel.transform(
      (value) => value ?? 'gpt-6.1-terra',
    ),
    RECRUITER_RESEARCH_PROVIDER: z
      .enum(['openai', 'deepseek'])
      .default(DEFAULT_RECRUITER_RESEARCH_PROVIDER),
    RECRUITER_RESEARCH_MODEL: optionalModel,
    DEEPSEEK_API_KEY: optionalKey,
    DEEPSEEK_MODEL: optionalModel.transform((model) => model ?? 'deepseek-chat'),
  })
  .superRefine((environment, context) => {
    const requireSetting = (key: keyof typeof environment, feature: string) => {
      if (environment[key]) return;
      context.addIssue({
        code: 'custom',
        path: [key],
        message: `Required for ${feature}`,
      });
    };

    const smtpPassword = environment.SMTP_PASSWORD ?? environment.SMTP_PASS;
    if (environment.RECRUITER_NOTIFICATION_FROM || environment.RECRUITER_NOTIFICATION_TO) {
      requireSetting('SMTP_HOST', 'SMTP notifications');
      requireSetting('RECRUITER_NOTIFICATION_FROM', 'SMTP notifications');
      requireSetting('RECRUITER_NOTIFICATION_TO', 'SMTP notifications');
      if (environment.SMTP_USER && !smtpPassword) {
        requireSetting('SMTP_PASSWORD', 'SMTP authentication');
      }
      if (smtpPassword) requireSetting('SMTP_USER', 'SMTP authentication');
    }

    if (environment.RECRUITER_GMAIL_POLLING_ENABLED) {
      requireSetting('GOOGLE_CLIENT_ID', 'Gmail polling');
      requireSetting('GOOGLE_CLIENT_SECRET', 'Gmail polling');
      requireSetting('GOOGLE_REFRESH_TOKEN', 'Gmail polling');
      requireSetting(
        environment.RECRUITER_DECISION_PROVIDER === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY',
        'recruiter email decisions',
      );
    }

    const from = environment.RECRUITER_GMAIL_RECOVERY_FROM;
    const to = environment.RECRUITER_GMAIL_RECOVERY_TO;
    if (from || to) {
      requireSetting('RECRUITER_GMAIL_RECOVERY_FROM', 'Gmail recovery');
      requireSetting('RECRUITER_GMAIL_RECOVERY_TO', 'Gmail recovery');
      if (from && to) {
        const duration = Date.parse(to) - Date.parse(from);
        if (duration <= 0 || duration > 7 * dayMs || Date.parse(to) > Date.now()) {
          context.addIssue({
            code: 'custom',
            path: ['RECRUITER_GMAIL_RECOVERY_TO'],
            message: 'Use a past UTC date or second-precision timestamp range of up to 7 days, with an exclusive end',
          });
        }
      }
    }
  })
  .transform((environment) => ({
    ...environment,
    SMTP_PASSWORD: environment.SMTP_PASSWORD ?? environment.SMTP_PASS,
    RECRUITER_DECISION_MODEL: environment.RECRUITER_DECISION_MODEL ??
      (environment.RECRUITER_DECISION_PROVIDER === DEFAULT_RECRUITER_DECISION_PROVIDER
        ? DEFAULT_RECRUITER_DECISION_MODEL
        : DEFAULT_RECRUITER_RESEARCH_MODEL),
    RECRUITER_RESEARCH_MODEL: environment.RECRUITER_RESEARCH_MODEL ??
      (environment.RECRUITER_RESEARCH_PROVIDER === DEFAULT_RECRUITER_RESEARCH_PROVIDER
        ? DEFAULT_RECRUITER_RESEARCH_MODEL
        : environment.OPENAI_MODEL),
  }));

export type Environment = z.infer<typeof environmentSchema>;

export function validateIntelligenceEnvironment(input: Record<string, unknown>) {
  const result = environmentSchema.safeParse(input);
  if (!result.success) {
    const invalid = result.error.issues.map((issue) =>
      issue.code === 'custom'
        ? `${issue.path.join('.')}: ${issue.message}`
        : `${issue.path.join('.')}: missing or invalid`,
    );
    throw new Error(`Invalid Intelligence configuration: ${invalid.join(', ')}`);
  }
  // Keep settings owned by the rest of the application.
  return { ...input, ...result.data };
}
