import type { ReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import { effectiveDateProblem, NEXT_CATALOG } from './catalog';

/**
 * What may be switched on, and for whom. Pure, so every refusal is a unit test.
 *
 * Scoring (`active`) needs the ledger and EVERY legal gate:
 *  - `catalogReviewedVersion`          the catalog version Legal approved;
 *  - `legalDocsPublishedVersion`       published terms, privacy, API terms with DPA
 *                                      and integrator docs;
 *  - `art27RepresentativeAppointedAt`  the GDPR Art. 27 representative;
 *  - `dpiaClosedAt`                    the data protection impact assessment closed.
 *
 * And independently of the switch, while the representative or the DPIA is
 * unrecorded, nobody not known to live outside the EEA is scored: the guard is on
 * the read path too, so it holds even if the row were written some other way.
 */

/** The first problem that forbids `settings`, or `null`. */
export function settingsProblem(settings: ReputationSettings): string | null {
  const reviewed = settings.catalogReviewedVersion;
  if (settings.nextCatalogEffectiveFrom) {
    const problem = effectiveDateProblem(settings.nextCatalogEffectiveFrom);
    if (problem) return problem;
    if (reviewed === null || reviewed < NEXT_CATALOG.version) {
      return `catalog v${NEXT_CATALOG.version} cannot be scheduled until its legal review is recorded (catalogReviewedVersion)`;
    }
  }
  if (!settings.active) return null;

  const missing = [
    settings.ledgerEnabled ? null : 'ledgerEnabled',
    reviewed === null ? 'catalogReviewedVersion' : null,
    settings.legalDocsPublishedVersion ? null : 'legalDocsPublishedVersion',
    settings.art27RepresentativeAppointedAt ? null : 'art27RepresentativeAppointedAt',
    settings.dpiaClosedAt ? null : 'dpiaClosedAt',
  ].filter((name): name is string => name !== null);
  return missing.length > 0 ? `scoring cannot be activated without ${missing.join(', ')}` : null;
}

/** Whether scoring is visible for one person. */
export function scoringVisibleFor(
  settings: ReputationSettings,
  subject: { readonly outsideEea: boolean } | null,
): boolean {
  if (!settings.ledgerEnabled || !settings.active) return false;
  const eeaCleared = Boolean(settings.art27RepresentativeAppointedAt && settings.dpiaClosedAt);
  return eeaCleared || subject?.outsideEea === true;
}
