/**
 * Service-credential scopes (§13.3).
 *
 * The list is split in two on purpose. §13.2 requires that privileged scopes are
 * not self-grantable: an application that could mint itself
 * `ethos:moderation:apply` would be able to move an Oxy Trust figure
 * directly, which is exactly the thing the whole architecture exists to prevent
 * (§2.2). Splitting them here means the rule is enforced by the type of the
 * issuing call rather than by remembering to check.
 */

/** Scopes an organization may grant to its own application credentials. */
export const APPLICATION_SCOPES = [
  'crowdsource:reports:write',
  'crowdsource:reports:read',
  'crowdsource:cases:read',
  'crowdsource:appeals:write',
  'crowdsource:enforcement:write',
  'crowdsource:webhooks:manage',
  'crowdsource:policies:manage',
  'crowdsource:schemas:manage',
  /** Write and withdraw community notes, and draw and submit ratings (the community notes ADR). */
  'crowdsource:community-notes:write',
  /** Read shown notes and a principal's own notes and ratings (the community notes ADR). */
  'crowdsource:community-notes:read',
  /**
   * Report an action to the Ethos ledger. Holding it prices nothing: the
   * catalog says which rules an application may report, and every current rule is
   * first-party only, so an external application holding this still cannot move a
   * person's points.
   */
  'crowdsource:ethos:write',
  /**
   * Read a person's Ethos summary. Holding it reads nothing on its own:
   * a third party additionally needs that person's consent for its tenant, and
   * until consent exists a third party is refused.
   */
  'crowdsource:ethos:read',
] as const;

/**
 * Internal scopes. These are never reachable through application credential
 * issuance; the surfaces that need them do not exist yet, and the issuing path
 * for them arrives with the module that consumes them rather than before it.
 */
export const PRIVILEGED_SCOPES = [
  'crowdsource:decisions:emit',
  'ethos:moderation:apply',
  'crowdsource:trust-safety:operate',
] as const;

export type ApplicationScope = (typeof APPLICATION_SCOPES)[number];
export type PrivilegedScope = (typeof PRIVILEGED_SCOPES)[number];
export type Scope = ApplicationScope | PrivilegedScope;

/**
 * The scope strings used before Reputation was renamed Ethos (2026-12-14), each
 * naming the SAME authority as its successor.
 *
 * A stored credential or an Oxy service token may still carry the old spelling,
 * so every place a scope is read compares canonical forms. Issuing stores only
 * the current one.
 */
const RETIRED_SCOPE_ALIASES: Readonly<Record<string, string>> = {
  'crowdsource:reputation:write': 'crowdsource:ethos:write',
  'crowdsource:reputation:read': 'crowdsource:ethos:read',
  'reputation:moderation:apply': 'ethos:moderation:apply',
};

/** The current spelling of a scope string; an unknown one comes back unchanged. */
export function canonicalScope(value: string): string {
  return Object.hasOwn(RETIRED_SCOPE_ALIASES, value) ? RETIRED_SCOPE_ALIASES[value]! : value;
}

/** Whether `held` grants `required`, under either spelling of either. */
export function holdsScope(held: readonly string[], required: string): boolean {
  const wanted = canonicalScope(required);
  return held.some((scope) => canonicalScope(scope) === wanted);
}

const APPLICATION_SCOPE_SET: ReadonlySet<string> = new Set(APPLICATION_SCOPES);
const PRIVILEGED_SCOPE_SET: ReadonlySet<string> = new Set(PRIVILEGED_SCOPES);

export function isApplicationScope(value: string): value is ApplicationScope {
  return APPLICATION_SCOPE_SET.has(value);
}

export function isPrivilegedScope(value: string): value is PrivilegedScope {
  return PRIVILEGED_SCOPE_SET.has(value);
}
