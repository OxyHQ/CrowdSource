import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { sql } from 'drizzle-orm';

import { createApp } from '../../app';
import { insertSessionBinding } from '../../db/postgres/repositories/reputationConduct';
import {
  createApplication,
  createOrganization,
  issueApplicationCredential,
} from '../../modules/tenancy/provisioning.service';
import type { ApplicationScope } from '../../modules/tenancy/scopes';
import { getPostgresDatabase } from '../../db/postgres/database';
import {
  writeReputationSettings,
  SETTINGS_OFF,
  type ReputationSettings,
} from '../../db/postgres/repositories/reputationSettings';
import { insertDecision } from '../../db/postgres/repositories/scoped/decisions';
import { withTenant } from '../../db/postgres/withTenant';
import { createTenantContext } from '../../db/tenantScope';
import { recordTenantTerms } from '../../modules/reputation/terms.service';
import { setApplicationStanding } from '../../modules/trust/applicationTrust.service';
import { newPublicId } from '../../utils/identifiers';
import { sampleEnvelope, type provisionTenant } from './tenants';

/** Support for the reputation suites: trusted tenants, signed terms, and decided cases. */

export type Tenant = Awaited<ReturnType<typeof provisionTenant>>;

export const person = (): string => `user_${randomUUID().replace(/-/g, '')}`;
export const eventId = (): string => `evt_${randomUUID().replace(/-/g, '')}`;

/**
 * A third party with signed terms: the terms are recorded BEFORE the credential,
 * because a reputation credential cannot be issued without them.
 */
export async function provisionWithTerms(
  scopes: readonly ApplicationScope[],
  purposes: Parameters<typeof signTerms>[1] = ['marketplace_trust'],
): Promise<Tenant> {
  const organization = await createOrganization({
    oxyAccountId: `oxy-org-${randomUUID()}`,
    slug: `test-${randomUUID()}`,
  });
  const application = await createApplication({
    organizationId: organization.organizationId,
    name: 'Reputation Reader',
  });
  await signTerms(application.applicationId, purposes);
  const credential = await issueApplicationCredential({
    organizationId: organization.organizationId,
    applicationId: application.applicationId,
    scopes,
  });
  return {
    organizationId: organization.organizationId,
    applicationId: application.applicationId,
    token: credential.token,
    tenant: {
      organizationId: organization.organizationId,
      applicationId: application.applicationId,
    },
  };
}

export async function trust(tenant: { applicationId: string }): Promise<void> {
  await setApplicationStanding({
    applicationId: tenant.applicationId,
    standing: 'trusted',
    reason: 'promotion_review_passed',
    byOxyUserId: 'staff_test',
  });
}

export async function signTerms(
  applicationId: string,
  purposes: ReadonlyArray<'marketplace_trust' | 'community_moderation'> = ['marketplace_trust'],
): Promise<void> {
  await recordTenantTerms(
    applicationId,
    {
      apiTermsVersion: '1.0',
      dpaVersion: '1.0',
      signedAt: '2026-12-03T00:00:00.000Z',
      signerName: 'Test Signer',
      signerEmail: 'signer@example.test',
      purposes: [...purposes],
    },
    { oxyUserId: 'staff_test', roles: ['security'] },
  );
}

/** Every gate recorded, scoring on and the EU/EEA open: what the ledger suites test under. */
export const ACTIVE_SETTINGS: ReputationSettings = {
  ...SETTINGS_OFF,
  ledgerEnabled: true,
  active: true,
  euEeaEnabled: true,
  catalogReviewedVersion: 6,
  legalDocsPublishedVersion: '1.0',
  art27RepresentativeAppointedAt: new Date('2026-12-01T00:00:00.000Z'),
  dpiaClosedAt: new Date('2026-12-02T00:00:00.000Z'),
};

export async function applySettings(settings: Partial<ReputationSettings> = {}): Promise<void> {
  await writeReputationSettings(getPostgresDatabase(), {
    ...ACTIVE_SETTINGS,
    ...settings,
    updatedBy: 'staff_test',
  });
}

/** The suite shares one database: leave it as a fresh deployment reads, dark. */
export async function clearSettings(): Promise<void> {
  await getPostgresDatabase().execute(sql`delete from reputation_settings`);
}

/** An identity binding of `userId` to the application, proven at `verifiedAt`. */
export async function bind(
  tenant: { applicationId: string },
  userId: string,
  verifiedAt: Date = new Date('2020-01-01T00:00:00.000Z'),
): Promise<void> {
  await insertSessionBinding(getPostgresDatabase(), {
    id: newPublicId('reputationBinding'),
    applicationId: tenant.applicationId,
    userId,
    verifiedAt,
  });
}

/**
 * A real case, filed over the API, whose report binds `userId` as an `oxy_user`
 * principal: the author of the material, or the person who reported it.
 */
export async function boundCase(
  tenant: Tenant,
  userId: string,
  role: 'author' | 'reporter' = 'author',
  /** `false` files the case about somebody with no proof they ever used the application. */
  bound = true,
): Promise<string> {
  if (bound) await bind(tenant, userId);
  const app = createApp();
  const unique = randomUUID();
  const envelope = sampleEnvelope({
    applicationId: tenant.applicationId,
    externalReportId: unique,
    subjectExternalId: `post_${unique}`,
    text: `material ${unique}`,
  });
  const binding = (principalRef: string, id: string) => ({
    principalRef,
    type: 'oxy_user' as const,
    externalPrincipalId: id,
    bindingProofId: id,
  });
  const response = await request(app)
    .post('/v1/reports')
    .set('authorization', `Bearer ${tenant.token}`)
    .set('idempotency-key', unique)
    .send({
      externalReportId: unique,
      envelope: {
        ...envelope,
        principalBindings: [
          binding('author_1', role === 'author' ? userId : person()),
          binding('reporter_1', role === 'reporter' ? userId : person()),
        ],
      },
    });
  if (response.status >= 300) throw new Error(`report refused: ${JSON.stringify(response.body)}`);
  return response.body.caseId as string;
}

export interface DecisionOverrides {
  readonly status?: string;
  readonly outcome?: string;
  readonly jurySize?: number;
  readonly juryWinningVotes?: number;
  readonly findings?: unknown[];
  readonly revision?: number;
}

export async function decisionFor(
  tenant: Tenant,
  caseId: string,
  over: DecisionOverrides = {},
): Promise<string> {
  const decisionId = newPublicId('decision');
  await withTenant(
    getPostgresDatabase(),
    createTenantContext(tenant.organizationId, tenant.applicationId),
    (tx) =>
      insertDecision(tx, {
        decisionId,
        organizationId: tenant.organizationId,
        applicationId: tenant.applicationId,
        caseId,
        revision: over.revision ?? 1,
        status: over.status ?? 'final',
        outcome: over.outcome ?? 'violation',
        contextSufficiency: 'sufficient',
        confidence: 0.9,
        findings: over.findings ?? [{ code: 'harassment.targeted_abuse', attribution: 'author' }],
        recommendedActions: [],
        jurySize: over.jurySize ?? 5,
        juryDecisiveVotes: over.jurySize ?? 5,
        juryWinningVotes: over.juryWinningVotes ?? 3,
        juryAgreement: 0.6,
        jurySpecialistPresent: false,
        policyVersionTaxonomy: 't',
        policyVersionApplication: 'a',
        policyVersionOxyConduct: 'o',
        supersedesDecisionId: null,
        agreeingReviewerIds: [],
        publishedAt: new Date(),
      }),
  );
  return decisionId;
}
