import type { ReputationSettings } from '../../db/postgres/repositories/reputationSettings';
import { effectiveDateProblem, NEXT_CATALOG } from './catalog';

/**
 * What may be switched on, and for whom. Pure, so every refusal is a unit test.
 *
 * Scoring (`active`) needs the ledger and the two gates that hold for everybody:
 *  - `catalogReviewedVersion`          the catalog version Legal approved;
 *  - `legalDocsPublishedVersion`       published terms, privacy, API terms with DPA
 *                                      and integrator docs.
 *
 * The EU/EEA is a separate switch (`euEeaEnabled`), off by default, with two gates of
 * its own:
 *  - `art27RepresentativeAppointedAt`  the GDPR Art. 27 representative;
 *  - `dpiaClosedAt`                    the data protection impact assessment closed.
 *
 * While it is closed, only a person KNOWN to live outside the EEA is processed at
 * all: unresolved residency counts as inside. `region.ts` applies that to the
 * database; the rule itself is `regionAllows`.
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
  if (settings.euEeaEnabled) {
    const missing = missingGates({
      art27RepresentativeAppointedAt: settings.art27RepresentativeAppointedAt,
      dpiaClosedAt: settings.dpiaClosedAt,
    });
    if (missing) return `the EU/EEA cannot be enabled without ${missing}`;
  }
  if (!settings.active) return null;

  const missing = missingGates({
    ledgerEnabled: settings.ledgerEnabled,
    catalogReviewedVersion: reviewed,
    legalDocsPublishedVersion: settings.legalDocsPublishedVersion,
  });
  return missing ? `scoring cannot be activated without ${missing}` : null;
}

function missingGates(gates: Record<string, unknown>): string {
  return Object.entries(gates)
    .filter(([, value]) => !value)
    .map(([name]) => name)
    .join(', ');
}

/**
 * Whether EU/EEA people may be processed: the switch AND both of its gates, so it
 * stays closed even if the row were written some other way.
 */
export function euEeaOpen(settings: ReputationSettings): boolean {
  return Boolean(
    settings.euEeaEnabled && settings.art27RepresentativeAppointedAt && settings.dpiaClosedAt,
  );
}

/** Whether one person may be processed. No knowledge of them is the EEA. */
export function regionAllows(
  settings: ReputationSettings,
  subject: { readonly outsideEea: boolean } | null,
): boolean {
  return subject?.outsideEea === true || euEeaOpen(settings);
}
