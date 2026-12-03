import { and, asc, desc, eq, gte, lt, lte, ne } from 'drizzle-orm';

import {
  reputationConductEffects,
  reputationIdentityBindings,
  type ReputationConductEffectRow,
  type ReputationIdentityBindingRow,
} from '../schema/reputation';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * Storage for the conduct axis and identity bindings. UNSCOPED for the same reason
 * the ledger is: a row is about a person, not owned by a tenant. The callers are
 * `modules/reputation/conduct/*`, the ledger service and account erasure.
 */

/** The application's live binding of this person, proven no later than `at`. */
export async function findBindingBefore(
  db: PgHandle,
  applicationId: string,
  userId: string,
  at: Date,
): Promise<ReputationIdentityBindingRow | null> {
  const [row] = await db
    .select()
    .from(reputationIdentityBindings)
    .where(
      and(
        eq(reputationIdentityBindings.userId, userId),
        eq(reputationIdentityBindings.applicationId, applicationId),
        eq(reputationIdentityBindings.status, 'active'),
        lte(reputationIdentityBindings.verifiedAt, at),
      ),
    )
    .orderBy(asc(reputationIdentityBindings.verifiedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Record a binding the person's session proved. A repeat changes nothing, so
 * `verified_at` stays the EARLIEST proof: moving it forward would stop covering
 * actions it already covered.
 */
export async function insertSessionBinding(
  db: PgHandle,
  binding: { id: string; applicationId: string; userId: string; verifiedAt: Date },
): Promise<void> {
  await db
    .insert(reputationIdentityBindings)
    .values({ ...binding, bindingType: 'session_proof' })
    .onConflictDoNothing();
}

export async function insertConductEffect(
  tx: PgTransactionHandle,
  effect: typeof reputationConductEffects.$inferInsert,
): Promise<void> {
  requireTransaction(tx);
  await tx.insert(reputationConductEffects).values(effect);
}

/** Prior strikes of one family inside the window, from OTHER incidents. */
export async function priorStrikeIncidents(
  db: PgHandle,
  userId: string,
  family: string,
  incidentId: string,
  since: Date,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ incidentId: reputationConductEffects.incidentId })
    .from(reputationConductEffects)
    .where(
      and(
        eq(reputationConductEffects.userId, userId),
        eq(reputationConductEffects.family, family),
        ne(reputationConductEffects.strikeStatus, 'reversed'),
        ne(reputationConductEffects.incidentId, incidentId),
        gte(reputationConductEffects.appliedAt, since),
      ),
    );
  return rows.map((row) => row.incidentId);
}

/** Still-applied effects an earlier revision of this incident left. */
export async function appliedEffectsBeforeRevision(
  db: PgHandle,
  incidentId: string,
  revision: number,
): Promise<ReputationConductEffectRow[]> {
  return db
    .select()
    .from(reputationConductEffects)
    .where(
      and(
        eq(reputationConductEffects.incidentId, incidentId),
        eq(reputationConductEffects.status, 'applied'),
        lt(reputationConductEffects.decisionRevision, revision),
      ),
    );
}

/** The effect behind a ledger row is undone: so are its strike and its risk. */
export async function reverseEffectOfTransaction(
  tx: PgTransactionHandle,
  transactionId: string,
  review: { reversalTransactionId: string; reason: string; at: Date },
): Promise<void> {
  requireTransaction(tx);
  const rows = await tx
    .select()
    .from(reputationConductEffects)
    .where(
      and(
        eq(reputationConductEffects.transactionId, transactionId),
        eq(reputationConductEffects.status, 'applied'),
      ),
    );
  for (const row of rows) {
    await tx
      .update(reputationConductEffects)
      .set({
        status: 'reversed',
        reversalTransactionId: review.reversalTransactionId,
        reversalReason: review.reason,
        reversedAt: review.at,
        strikeStatus: row.strikeStatus === null ? null : 'reversed',
        strikeResolvedAt: row.strikeStatus === null ? null : review.at,
        updatedAt: review.at,
      })
      .where(eq(reputationConductEffects.id, row.id));
  }
}

export async function effectsOfPerson(
  db: PgHandle,
  userId: string,
  limit?: number,
): Promise<ReputationConductEffectRow[]> {
  const query = db
    .select()
    .from(reputationConductEffects)
    .where(eq(reputationConductEffects.userId, userId))
    .orderBy(desc(reputationConductEffects.appliedAt), desc(reputationConductEffects.id));
  return limit === undefined ? query : query.limit(limit);
}

export async function eraseConductOfPerson(
  tx: PgTransactionHandle,
  userId: string,
): Promise<{ effectsDeleted: number; bindingsDeleted: number }> {
  requireTransaction(tx);
  const effects = await tx
    .delete(reputationConductEffects)
    .where(eq(reputationConductEffects.userId, userId))
    .returning({ id: reputationConductEffects.id });
  const bindings = await tx
    .delete(reputationIdentityBindings)
    .where(eq(reputationIdentityBindings.userId, userId))
    .returning({ id: reputationIdentityBindings.id });
  return { effectsDeleted: effects.length, bindingsDeleted: bindings.length };
}
