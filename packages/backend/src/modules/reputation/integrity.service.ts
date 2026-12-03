import { REPUTATION_CONTEXTS, type ReputationContext } from '@crowdsource.you/contracts';

import { getPostgresDatabase } from '../../db/postgres/database';
import {
  actorEdgesSince,
  liveGainsOfSource,
  verifiedUsersOfSourceSince,
} from '../../db/postgres/repositories/reputation';
import { insertReputationStaffAudit } from '../../db/postgres/repositories/reputationSettings';
import {
  findSourceWeight,
  insertFlag,
  listSourceWeights,
  reviewCountsBySource,
  upsertSourceWeight,
} from '../../db/postgres/repositories/reputationTrust';
import { withTransaction } from '../../db/transaction';
import { ApiError } from '../../http/apiError';
import { newPublicId } from '../../utils/identifiers';
import { revokeCredential, listApplicationCredentials } from '../tenancy/provisioning.service';
import { applications, organizations } from '../tenancy/tenancy.collections';
import { FIRST_GENERIC_CATALOG_VERSION, NEXT_CATALOG } from './catalog';
import { detectRings } from './reciprocity';
import { reverseWithin } from './reputation.service';
import { computeSourceWeight, smoothSourceWeight } from './sourceWeight';

/**
 * Keeping the sources and the graph honest: the monthly source-weight recompute, a
 * fraud finding against a source, and the collusion sweep. All three are
 * deterministic functions of the ledger and the catalog.
 *
 * A SOURCE is an operator (an organization), so several applications of one operator
 * share one weight and one fate.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const wholeMonths = (from: Date, to: Date): number =>
  Math.max(
    0,
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
      (to.getUTCMonth() - from.getUTCMonth()) -
      (to.getUTCDate() < from.getUTCDate() ? 1 : 0),
  );

/** Whether a fraud finding stands against this source. */
export async function sourceHasFraudFinding(sourceGroupId: string): Promise<boolean> {
  return (await listSourceWeights(getPostgresDatabase(), sourceGroupId)).some((w) => w.fraudAt);
}

/**
 * Recompute every source's weight, per category, from the ledger and the verified
 * people it reached. Run monthly. A fraud finding is never raised by a recompute.
 */
export async function recomputeSourceWeights(now: Date = new Date()): Promise<number> {
  const generic = NEXT_CATALOG.generic;
  if (!generic) throw new Error('The source weight belongs to the generic catalog.');
  const config = generic.sourceWeight;
  const db = getPostgresDatabase();
  let written = 0;
  for (const counts of await reviewCountsBySource(db)) {
    const previous = await findSourceWeight(db, counts.sourceGroupId, counts.context);
    if (previous?.fraudAt) continue;
    const organization = await organizations.findOne({ organizationId: counts.sourceGroupId });
    const verifiedUsers = await verifiedUsersOfSourceSince(
      db,
      counts.sourceGroupId,
      new Date(now.getTime() - config.users.windowDays * DAY_MS),
    );
    const ageMonths = wholeMonths(organization?.createdAt ?? counts.firstAt, now);
    const computed = computeSourceWeight(config, {
      upheld: counts.upheld,
      reviewed: counts.reviewed,
      verifiedUsers90d: verifiedUsers,
      ageMonths,
    });
    await upsertSourceWeight(db, {
      sourceGroupId: counts.sourceGroupId,
      context: counts.context,
      weight: smoothSourceWeight(config, previous?.weight ?? null, computed),
      weightVersion: config.version,
      upheld: counts.upheld,
      reviewed: counts.reviewed,
      verifiedUsers,
      ageMonths,
      computedAt: now,
    });
    written += 1;
  }
  return written;
}

/**
 * A fraud finding against the source an application belongs to: weight 0 in every
 * category at once, every credential of the operator revoked, and every live gain it
 * minted reversed by compensating rows. Deductions it reported stay: undoing those
 * is a restoration or an appeal, not a punishment of the person they were about.
 */
export async function recordFraudFinding(
  applicationId: string,
  actor: { readonly oxyUserId: string; readonly roles: readonly string[] },
  now: Date = new Date(),
): Promise<{ sourceGroupId: string; credentialsRevoked: number; gainsReversed: number }> {
  const application = await applications.findOne({ applicationId });
  if (!application) throw new ApiError('not_found', 'No such application.');
  const sourceGroupId = application.organizationId;

  const outcome = await withTransaction(async (tx) => {
    for (const context of REPUTATION_CONTEXTS as readonly ReputationContext[]) {
      await upsertSourceWeight(tx, {
        sourceGroupId,
        context,
        weight: 0,
        weightVersion: NEXT_CATALOG.generic?.sourceWeight.version ?? 1,
        upheld: 0,
        reviewed: 0,
        verifiedUsers: 0,
        ageMonths: 0,
        fraudAt: now,
        computedAt: now,
      });
    }
    const gains = await liveGainsOfSource(tx, sourceGroupId);
    for (const gain of gains) {
      await reverseWithin(
        tx,
        gain.id,
        {
          reviewedByUserId: null,
          reason: 'The application that reported this was found to have fabricated events.',
          basis: 'tenant_fraud',
        },
        now,
      );
    }
    await insertFlag(tx, {
      id: newPublicId('auditEvent'),
      kind: 'tenant_fraud',
      sourceGroupId,
      detail: { gainsReversed: gains.length },
    });
    await insertReputationStaffAudit(tx, {
      staffAuditId: newPublicId('auditEvent'),
      action: 'staff.reputation.fraud.recorded',
      actorOxyUserId: actor.oxyUserId,
      roles: [...actor.roles],
      applicationId,
      occurredAt: now,
    });
    return { gainsReversed: gains.length };
  });

  let credentialsRevoked = 0;
  for (const sibling of await applications.find({ organizationId: sourceGroupId })) {
    for (const credential of await listApplicationCredentials(
      sourceGroupId,
      sibling.applicationId,
    )) {
      if (credential.status !== 'active') continue;
      await revokeCredential({
        organizationId: sourceGroupId,
        applicationId: sibling.applicationId,
        credentialId: credential.credentialId,
      });
      credentialsRevoked += 1;
    }
  }
  return { sourceGroupId, credentialsRevoked, ...outcome };
}

/**
 * The collusion sweep, over gains priced by the generic catalog only: it never
 * touches history written under v4. Each flagged person's mutual gains are reversed
 * and a flag is raised for a human. Idempotent: a reversed gain is no longer live.
 */
export async function sweepReciprocity(
  now: Date = new Date(),
): Promise<{ people: number; gainsReversed: number }> {
  const generic = NEXT_CATALOG.generic;
  if (!generic) throw new Error('The collusion sweep belongs to the generic catalog.');
  const since = new Date(now.getTime() - generic.reciprocity.windowDays * DAY_MS);
  const edges = await actorEdgesSince(getPostgresDatabase(), since, FIRST_GENERIC_CATALOG_VERSION);
  const rings = detectRings(edges, generic.reciprocity);
  let gainsReversed = 0;
  for (const ring of rings) {
    await withTransaction(async (tx) => {
      for (const id of ring.edgeIds) {
        await reverseWithin(
          tx,
          id,
          {
            reviewedByUserId: null,
            reason:
              'These points came mostly from people you also gave points to, so they were removed.',
            basis: 'collusion',
          },
          now,
        );
        gainsReversed += 1;
      }
      await insertFlag(tx, {
        id: newPublicId('auditEvent'),
        kind: 'reciprocity',
        subjectUserId: ring.userId,
        detail: {
          gains: ring.edgeIds.length,
          counterparties: ring.counterparties,
          share: ring.share,
        },
      });
    });
  }
  return { people: rings.length, gainsReversed };
}
