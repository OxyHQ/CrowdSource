import { z } from 'zod';

/** Treat a blank or whitespace-only variable as absent. */
const optionalString = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}, z.string().optional());

/** What the nightly reconciliation of Oxy file references does (`docs/architecture/evidence-files.md`). */
export const OXY_FILE_RECONCILIATION_MODES = ['apply', 'dry_run', 'off'] as const;

/**
 * The environment carries secrets and the one runtime switch (`NODE_ENV`), and
 * nothing else. Everything below that used to be an environment variable is a
 * pinned constant: a value that is the same in every deployment is code, and
 * changing it is a reviewed change, not an edit to a task definition.
 */
const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Required application-role connection; migrations use MIGRATOR_DATABASE_URL separately. */
  DATABASE_URL: z.string().min(1),
  WEBHOOK_SECRET_ENCRYPTION_KEY: optionalString,
  /**
   * The signing secret Oxy returned when this service's file-events endpoint
   * was set (oxy ADR 0043 D9; `docs/architecture/evidence-files.md`). Optional
   * so the endpoint can answer Oxy's verification challenge before it exists;
   * without it every signed event answers 503 and Oxy retries.
   */
  OXY_FILES_WEBHOOK_SECRET: optionalString,
  /**
   * Development and test seam only: points the Oxy client at a local or stubbed
   * issuer. Production never sets it; there the endpoint is `OXY_API_URL_PRODUCTION`.
   */
  OXY_API_URL: optionalString,
});

/** The port the container listens on (the image's `EXPOSE` and health check name it too). */
export const PORT = 3000;

/** Oxy's identity API in the one deployed environment. */
export const OXY_API_URL_PRODUCTION = 'https://api.oxy.so';

/**
 * The nightly reconciliation of this service's Oxy file references: `apply`
 * keeps Oxy's record of evidence in use exact. `dry_run` (counts only) and
 * `off` remain valid arguments to the reconciliation function for operators
 * running it by hand.
 */
const OXY_FILE_RECONCILIATION = 'apply' satisfies (typeof OXY_FILE_RECONCILIATION_MODES)[number];

/**
 * The lowest personhood score that may decide a real case (§8.2). The right
 * value depends on how many real reviewers exist, which changes: change it here,
 * in a reviewed commit, with the eligibility tests that pin it.
 */
const REVIEWER_MIN_PERSONHOOD_CONFIDENCE = 0.5;

/** How many eligible candidates one sortition draw samples before it picks a panel. */
const SORTITION_CANDIDATE_SAMPLE_SIZE = 400;

function loadConfig() {
  const parsed = environmentSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration — ${issues}`);
  }

  const environment = parsed.data;
  const isProduction = environment.NODE_ENV === 'production';
  return {
    nodeEnv: environment.NODE_ENV,
    isProduction,
    port: PORT,
    logLevel: environment.NODE_ENV === 'development' ? ('debug' as const) : ('info' as const),
    databaseUrl: environment.DATABASE_URL,
    webhookSecretEncryptionKey: environment.WEBHOOK_SECRET_ENCRYPTION_KEY,
    oxy: {
      apiUrl: environment.OXY_API_URL ?? (isProduction ? OXY_API_URL_PRODUCTION : undefined),
      filesWebhookSecret: environment.OXY_FILES_WEBHOOK_SECRET,
      fileReconciliation: OXY_FILE_RECONCILIATION as (typeof OXY_FILE_RECONCILIATION_MODES)[number],
    },
    reviewer: { minPersonhoodConfidence: REVIEWER_MIN_PERSONHOOD_CONFIDENCE },
    sortition: { candidateSampleSize: SORTITION_CANDIDATE_SAMPLE_SIZE },
  } as const;
}

export type AppConfig = ReturnType<typeof loadConfig>;
export const config: AppConfig = loadConfig();
