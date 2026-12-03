// Base URLs: production is a constant; anything else talks to a local backend.
//
// Nothing here reads the environment except `NODE_ENV`, which the bundler sets.
// A value that is the same in every deployment is code (`docs/agent-rules.md`),
// so there is no `EXPO_PUBLIC_*` variable to forget in a build.
export const IS_DEVELOPMENT = process.env.NODE_ENV === 'development';

export const API_URL =
  process.env.NODE_ENV === 'production'
    ? 'https://api.crowdsource.oxy.so'
    : 'http://localhost:3000';

export const OXY_BASE_URL =
  process.env.NODE_ENV === 'production' ? 'https://api.oxy.so' : 'http://localhost:3001';

/**
 * CrowdSource's registered Oxy client id (the ApplicationCredential publicKey,
 * `oxy_dk_…`), required by @oxy.so/services for the cross-app device sign-in
 * flow. Public by construction, and the same id `app.config.js` bakes into the
 * Oxy Updates manifest URL and `publish-update.yml` publishes under. The
 * reviewer app and the console are one product with one client id; each origin
 * is its own registered redirect surface on it.
 */
export const OXY_CLIENT_ID = 'oxy_dk_609770191a2478cda9dd190a338b1f7a827375634a589cb8';

/** Registered OAuth redirect surface for this web origin (exact match). */
export const OXY_AUTH_REDIRECT_URI = 'https://console.crowdsource.oxy.so';

/** Public web origin of the console. */
export const WEB_BASE_URL = 'https://console.crowdsource.oxy.so';
