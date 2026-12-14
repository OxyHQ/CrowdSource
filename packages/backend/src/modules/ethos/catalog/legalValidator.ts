import type { CatalogFile, CatalogRule } from './catalogSchema';

/**
 * The legal rules every catalog must satisfy, as code, so a rule that breaks one
 * fails the build rather than a review.
 *
 * Two layers. The STRUCTURAL one is `basis`, a closed allow-list: a rule must say
 * which kind of thing it is about and there is no kind for money, holdings, fines
 * or a public-service procedure. The NAMED one below rejects a rule whose key
 * says it is about something forbidden, which is what catches a rule that hides a
 * forbidden subject behind an allowed basis.
 *
 * Points are never about: purchases, payments, subscriptions or Plus, donations,
 * FairCoin holdings, council or municipal debts and fines, or completing a
 * public-service procedure; protected grounds; criminal records, police or court
 * data; opinions; health; private life; being reported; losing as a jury minority;
 * exercising a right (appealing, complaining, withdrawing consent); or not using a
 * product.
 */

/** Tokens of a rule key (split on `_`) that a rule may never be about. */
const FORBIDDEN_TOKENS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    purchase: 'purchases',
    purchased: 'purchases',
    buy: 'purchases',
    bought: 'purchases',
    order: 'purchases',
    checkout: 'purchases',
    pay: 'payments',
    paid: 'payments',
    payment: 'payments',
    payments: 'payments',
    subscribe: 'subscriptions',
    subscribed: 'subscriptions',
    subscription: 'subscriptions',
    plus: 'subscriptions',
    premium: 'subscriptions',
    membership: 'subscriptions',
    donate: 'donations',
    donated: 'donations',
    donation: 'donations',
    tip: 'donations',
    faircoin: 'holdings',
    coin: 'holdings',
    holding: 'holdings',
    holdings: 'holdings',
    wallet: 'holdings',
    balance: 'holdings',
    municipal: 'municipal debts or fines',
    council: 'municipal debts or fines',
    fine: 'municipal debts or fines',
    fines: 'municipal debts or fines',
    tax: 'municipal debts or fines',
    debt: 'municipal debts or fines',
    procedure: 'public-service procedures',
    paperwork: 'public-service procedures',
    permit: 'public-service procedures',
    registration: 'public-service procedures',
    race: 'protected grounds',
    ethnicity: 'protected grounds',
    religion: 'protected grounds',
    gender: 'protected grounds',
    disability: 'protected grounds',
    nationality: 'protected grounds',
    orientation: 'protected grounds',
    age: 'protected grounds',
    pregnancy: 'protected grounds',
    criminal: 'criminal, police or court data',
    police: 'criminal, police or court data',
    court: 'criminal, police or court data',
    conviction: 'criminal, police or court data',
    arrest: 'criminal, police or court data',
    opinion: 'opinions',
    political: 'opinions',
    vote_choice: 'opinions',
    health: 'health',
    medical: 'health',
    private: 'private life',
    family: 'private life',
    relationship: 'private life',
    reported: 'being reported',
    minority: 'losing as a jury minority',
    appeal: 'exercising a right',
    appealed: 'exercising a right',
    complaint: 'exercising a right',
    consent: 'exercising a right',
    withdraw: 'exercising a right',
    erasure: 'exercising a right',
    inactive: 'not using a product',
    inactivity: 'not using a product',
    unused: 'not using a product',
    login: 'using a product',
    streak: 'using a product',
  }),
);

/** Attestations an agreement default must carry: certain, due, undisputed, with notice. */
const DEFAULT_ATTESTATIONS = ['debt_certain', 'debt_due', 'debt_undisputed', 'prior_notice_given'];

export const NEGATIVE_EXPIRY_MONTHS = 12;
export const BAD_FAITH_FINDING = 'platform_abuse.report_abuse';
/** The published pair period (catalog legal rules §2): a rolling 12 months. */
export const PAIR_PERIOD_MONTHS = 12;

function problemsOf(rule: CatalogRule, generic: boolean): string[] {
  const problems: string[] = [];
  for (const token of rule.ruleId.split('_')) {
    const forbidden = FORBIDDEN_TOKENS.get(token);
    if (forbidden) problems.push(`${rule.ruleId}: points may never be about ${forbidden}`);
  }
  if (!generic) return problems;

  if (!rule.basis) problems.push(`${rule.ruleId}: has no lawful basis`);
  if (rule.points < 0) {
    if (rule.automatic) problems.push(`${rule.ruleId}: a deduction is never automatic`);
    if (rule.expiresAfterMonths !== NEGATIVE_EXPIRY_MONTHS) {
      problems.push(`${rule.ruleId}: a deduction expires after ${NEGATIVE_EXPIRY_MONTHS} months`);
    }
    if (!rule.subjectRole)
      problems.push(`${rule.ruleId}: a deduction says whom in the case it is about`);
  }
  // A rejected report on its own takes nothing: a jury must find clear bad faith (DSA art. 23).
  if (
    rule.points < 0 &&
    rule.basis === 'report_accuracy' &&
    !rule.findingCodes?.includes(BAD_FAITH_FINDING)
  ) {
    problems.push(`${rule.ruleId}: a report costs points only on a finding of bad faith`);
  }
  if (
    rule.points <= -10 &&
    rule.basis === 'agreement_event' &&
    !DEFAULT_ATTESTATIONS.every((a) =>
      (rule.attestations as readonly string[] | undefined)?.includes(a),
    )
  ) {
    problems.push(
      `${rule.ruleId}: a default needs a certain, due, undisputed debt and prior notice`,
    );
  }
  return problems;
}

/** Every legal problem in a catalog; empty when it is sound. */
export function legalProblems(catalog: CatalogFile): string[] {
  const problems = catalog.rules.flatMap((rule) => problemsOf(rule, catalog.formula === 'generic'));
  // A retired catalog is an archive of what was announced; it prices nothing.
  if (catalog.status === 'retired') return problems;
  for (const { ruleId, pair } of catalog.rules) {
    if (pair && !('windowMonths' in pair && pair.windowMonths === PAIR_PERIOD_MONTHS)) {
      problems.push(`${ruleId}: a pair counts once per rolling ${PAIR_PERIOD_MONTHS} months`);
    }
  }
  return problems;
}
