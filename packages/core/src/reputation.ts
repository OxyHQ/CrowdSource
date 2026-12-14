/**
 * The names this client carried before Reputation was renamed Ethos (2026-12-14),
 * kept so an adopter of the earlier release still compiles and runs.
 *
 * Each is the SAME class as its successor, never a subclass or a copy, so
 * `instanceof` holds through either name. New code uses `Ethos`.
 */

import { CrowdSourceEthosInputError, Ethos, type EthosRequestOptions } from './ethos.js';

/** @deprecated Renamed to {@link Ethos}. */
export const Reputation = Ethos;
/** @deprecated Renamed to {@link Ethos}. */
export type Reputation = Ethos;

/** @deprecated Renamed to {@link CrowdSourceEthosInputError}. */
export const CrowdSourceReputationInputError = CrowdSourceEthosInputError;
/** @deprecated Renamed to {@link CrowdSourceEthosInputError}. */
export type CrowdSourceReputationInputError = CrowdSourceEthosInputError;

/** @deprecated Renamed to {@link EthosRequestOptions}. */
export type ReputationRequestOptions = EthosRequestOptions;
