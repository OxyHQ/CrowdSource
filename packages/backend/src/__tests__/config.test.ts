import { afterEach, describe, expect, it } from 'bun:test';

import { stubEnv, unstubAllEnvs } from './support/testDoubles';

/**
 * `config` is a module-level singleton evaluated at import, which is the point:
 * a malformed deployment must fail at boot, not at the first request that
 * happens to read the bad value. Each case therefore re-imports the module with
 * a mutated environment.
 *
 * Under a specifier no earlier case used: Bun keeps a module whose evaluation
 * THREW in its registry for good, so forgetting it the way `resetModules` does
 * would hand the next case the previous case's error. A query string is a new
 * module record, evaluated afresh, which is what vitest's `resetModules` gave.
 */
let loads = 0;
async function loadConfigModule(environment: Record<string, string>) {
  unstubAllEnvs();
  for (const [key, value] of Object.entries(environment)) {
    stubEnv(key, value);
  }
  loads += 1;
  return import(`../config/index.ts?load=${loads}`) as Promise<typeof import('../config')>;
}

afterEach(() => {
  unstubAllEnvs();
});

describe('config', () => {
  it('applies defaults when only NODE_ENV is set', async () => {
    const { config } = await loadConfigModule({ NODE_ENV: 'test' });

    expect(config.nodeEnv).toBe('test');
    expect(config.isProduction).toBe(false);
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe('info');
    expect(config.reviewer.minPersonhoodConfidence).toBe(0.5);
    expect(config.sortition.candidateSampleSize).toBe(400);
  });

  it('derives the log level from NODE_ENV', async () => {
    expect((await loadConfigModule({ NODE_ENV: 'development' })).config.logLevel).toBe('debug');
    expect((await loadConfigModule({ NODE_ENV: 'production' })).config.logLevel).toBe('info');
  });

  it('ignores variables that are constants now', async () => {
    const { config } = await loadConfigModule({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      OXY_FILE_RECONCILIATION: 'off',
      REVIEWER_MIN_PERSONHOOD_CONFIDENCE: '0.9',
      SORTITION_CANDIDATE_SAMPLE_SIZE: '5',
    });

    expect(config.isProduction).toBe(true);
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe('info');
    expect(config.oxy.fileReconciliation).toBe('apply');
    expect(config.reviewer.minPersonhoodConfidence).toBe(0.5);
    expect(config.sortition.candidateSampleSize).toBe(400);
  });

  it('points production at Oxy without being told, and leaves other environments unconfigured', async () => {
    unstubAllEnvs();
    stubEnv('OXY_API_URL', '');
    const production = await loadConfigModule({ NODE_ENV: 'production', OXY_API_URL: '' });
    expect(production.config.oxy.apiUrl).toBe('https://api.oxy.so');

    const test = await loadConfigModule({ NODE_ENV: 'test', OXY_API_URL: '' });
    expect(test.config.oxy.apiUrl).toBeUndefined();

    const seam = await loadConfigModule({ NODE_ENV: 'test', OXY_API_URL: 'http://127.0.0.1:9' });
    expect(seam.config.oxy.apiUrl).toBe('http://127.0.0.1:9');
  });

  it('reconciles Oxy file references, and reads the webhook secret when set', async () => {
    const defaults = await loadConfigModule({ NODE_ENV: 'test' });
    expect(defaults.config.oxy.fileReconciliation).toBe('apply');
    expect(defaults.config.oxy.filesWebhookSecret).toBeUndefined();

    const set = await loadConfigModule({ NODE_ENV: 'test', OXY_FILES_WEBHOOK_SECRET: 'whsec_x' });
    expect(set.config.oxy.filesWebhookSecret).toBe('whsec_x');
  });

  it('names the offending field when a value is malformed', async () => {
    await expect(loadConfigModule({ NODE_ENV: 'staging' })).rejects.toThrow(
      /Invalid environment configuration.*NODE_ENV/s,
    );
  });

  it('reads DATABASE_URL', async () => {
    const { config } = await loadConfigModule({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://crowdsource_app:secret@db.internal/crowdsource',
    });

    expect(config.databaseUrl).toBe('postgres://crowdsource_app:secret@db.internal/crowdsource');
  });

  /**
   * The one required variable, and the reason it is required rather than
   * optional-with-a-503 like `WEBHOOK_SECRET_ENCRYPTION_KEY`.
   *
   * An absent database cannot degrade this service into something noticeable.
   * Under `FORCE` row security a scoped read with no working connection — or
   * with no tenant parameters set — returns ZERO ROWS rather than erroring, and
   * zero rows is what a customer with no cases legitimately sees. So a task with
   * no database serves traffic, passes every status-code check, and tells every
   * customer their data is gone. Production cannot contradict that: the database
   * being migrated to holds two documents. Boot is the only place it is
   * catchable, which is what this refusal buys.
   */
  it('refuses to boot without DATABASE_URL', async () => {
    await expect(loadConfigModule({ NODE_ENV: 'test', DATABASE_URL: '' })).rejects.toThrow(
      /Invalid environment configuration.*DATABASE_URL/s,
    );
  });
});
