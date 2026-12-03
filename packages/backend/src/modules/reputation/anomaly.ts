import { logger } from '../../utils/logger';

/**
 * Anomaly alerts.
 *
 * An alert is a structured `reputation.anomaly` log line carrying counts and ids
 * and nothing else: no evidence reference, no reason text, never material. It is
 * what an operator's log alarm keys on. None of these REFUSES a request: a refusal
 * on a heuristic turns a false positive into a lost event, where an alert turns it
 * into a question for a person. Hard limits are the catalog's `limits` and the
 * single-event cap, which are enforced.
 *
 * The two velocity alerts fire when a count CROSSES its threshold (equals it), not
 * on every row past it, so a burst is one line rather than thousands. A self-claim
 * and a limit reached are alerts about ONE event each and fire per event: a tenant
 * that keeps reporting capped endorsements is exactly what they exist to show.
 */

export type ReputationAnomaly =
  | {
      readonly kind: 'application_velocity';
      readonly applicationId: string;
      readonly rowsLastHour: number;
      readonly threshold: number;
    }
  | {
      readonly kind: 'person_source_velocity';
      readonly applicationId: string;
      readonly rowsLastDay: number;
      readonly threshold: number;
    }
  | { readonly kind: 'self_claim'; readonly applicationId: string; readonly ruleId: string }
  | {
      readonly kind: 'limit_reached';
      readonly applicationId: string;
      readonly ruleId: string;
      readonly limit: string;
    };

export function raiseAnomaly(anomaly: ReputationAnomaly): void {
  logger.warn({ event: 'reputation.anomaly', ...anomaly }, 'Reputation anomaly');
}
