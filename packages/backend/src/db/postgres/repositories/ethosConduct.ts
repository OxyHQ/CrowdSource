import { and, asc, desc, eq, gte, lt, lte, ne } from 'drizzle-orm';

import {
  ethosConductEffects,
  ethosIdentityBindings,
  type EthosConductEffectRow,
  type EthosIdentityBindingRow,
} from '../schema/ethos';
import { requireTransaction, type PgHandle, type PgTransactionHandle } from '../withTenant';

/**
 * Storage for the conduct axis and identity bindings. UNSCOPED for the same reason
 * the ledger is: a row is about a person, not owned by a tenant. The callers are
 * `modules/ethos/conduct/*`, the ledger service and account erasure.
 */

/** The application's live binding of this person, proven no later than `at`. */
export async function findBindingBefore(
  db: PgHandle,
  applicationId: string,
  userId: string,
  at: Date,
): Promise<EthosIdentityBindingRow | null> {
  const [row] = await db
    .select()
    .from(ethosIdentityBindings)
    .where(
      and(
        eq(ethosIdentityBindings.userId, userId),
        eq(ethosIdentityBindings.applicationId, applicationId),
        eq(ethosIdentityBindings.status, 'active'),
        lte(ethosIdentityBindings.verifiedAt, at),
      ),
    )
    .orderBy(asc(ethosIdentityBindings.verifiedAt))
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
    .insert(ethosIdentityBindings)
    .values({ ...binding, bindingType: 'session_proof' })
    .onConflictDoNothing();
}

export async function insertConductEffect(
  tx: PgTransactionHandle,
  effect: typeof ethosConductEffects.$inferInsert,
): Promise<void> {
  requireTransaction(tx);
  await tx.insert(ethosConductEffects).values(effect);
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
    .selectDistinct({ incidentId: ethosConductEffects.incidentId })
    .from(ethosConductEffects)
    .where(
      and(
        eq(ethosConductEffects.userId, userId),
        eq(ethosConductEffects.family, family),
        ne(ethosConductEffects.strikeStatus, 'reversed'),
        ne(ethosConductEffects.incidentId, incidentId),
        gte(ethosConductEffects.appliedAt, since),
      ),
    );
  return rows.map((row) => row.incidentId);
}

/** Still-applied effects an earlier revision of this incident left. */
export async function appliedEffectsBeforeRevision(
  db: PgHandle,
  incidentId: string,
  revision: number,
): Promise<EthosConductEffectRow[]> {
  return db
    .select()
    .from(ethosConductEffects)
    .where(
      and(
        eq(ethosConductEffects.incidentId, incidentId),
        eq(ethosConductEffects.status, 'applied'),
        lt(ethosConductEffects.decisionRevision, revision),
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
    .from(ethosConductEffects)
    .where(
      and(
        eq(ethosConductEffects.transactionId, transactionId),
        eq(ethosConductEffects.status, 'applied'),
      ),
    );
  for (const row of rows) {
    await tx
      .update(ethosConductEffects)
      .set({
        status: 'reversed',
        reversalTransactionId: review.reversalTransactionId,
        reversalReason: review.reason,
        reversedAt: review.at,
        strikeStatus: row.strikeStatus === null ? null : 'reversed',
        strikeResolvedAt: row.strikeStatus === null ? null : review.at,
        updatedAt: review.at,
      })
      .where(eq(ethosConductEffects.id, row.id));
  }
}

export async function effectsOfPerson(
  db: PgHandle,
  userId: string,
  limit?: number,
): Promise<EthosConductEffectRow[]> {
  const query = db
    .select()
    .from(ethosConductEffects)
    .where(eq(ethosConductEffects.userId, userId))
    .orderBy(desc(ethosConductEffects.appliedAt), desc(ethosConductEffects.id));
  return limit === undefined ? query : query.limit(limit);
}

export async function eraseConductOfPerson(
  tx: PgTransactionHandle,
  userId: string,
): Promise<{ effectsDeleted: number; bindingsDeleted: number }> {
  requireTransaction(tx);
  const effects = await tx
    .delete(ethosConductEffects)
    .where(eq(ethosConductEffects.userId, userId))
    .returning({ id: ethosConductEffects.id });
  const bindings = await tx
    .delete(ethosIdentityBindings)
    .where(eq(ethosIdentityBindings.userId, userId))
    .returning({ id: ethosIdentityBindings.id });
  return { effectsDeleted: effects.length, bindingsDeleted: bindings.length };
}
