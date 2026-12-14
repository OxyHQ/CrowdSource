import { EthosTermsSchema } from '@crowdsource.you/contracts';
import { Router, type Request } from 'express';
import { z } from 'zod';

import { getPostgresDatabase } from '../../db/postgres/database';
import { readEthosSettings } from '../../db/postgres/repositories/ethosSettings';
import { ApiError } from '../../http/apiError';
import { parseOrThrow } from '../../http/parseBody';
import { isPublicId } from '../../utils/identifiers';
import { requestStaff, requireStaffRole } from '../console/consoleAuth';
import { recordFraudFinding } from './integrity.service';
import { changeEthosSettings } from './settings.service';
import { recordTenantTerms } from './terms.service';

/**
 * Trust & Safety's Ethos controls: the switches and legal-gate records, a
 * third party's signed terms, and a fraud finding. Every change is audited. None of
 * them can move one person's points by hand: there is no such route anywhere.
 */
export const ethosStaffRouter: Router = Router();

const nullableDate = z.iso.datetime().nullable().optional();
const SettingsChangeSchema = z.strictObject({
  ledgerEnabled: z.boolean().optional(),
  active: z.boolean().optional(),
  euEeaEnabled: z.boolean().optional(),
  nextCatalogEffectiveFrom: nullableDate,
  catalogReviewedVersion: z.number().int().positive().nullable().optional(),
  legalDocsPublishedVersion: z.string().min(1).max(64).nullable().optional(),
  art27RepresentativeAppointedAt: nullableDate,
  dpiaClosedAt: nullableDate,
  identitySourceApplicationId: z.string().min(1).max(64).nullable().optional(),
});

const asDate = (value: string | null | undefined): Date | null | undefined =>
  value === undefined ? undefined : value === null ? null : new Date(value);

const actorOf = (request: Request) => {
  const staff = requestStaff(request);
  return { oxyUserId: staff.operatorId, roles: staff.roles };
};

function applicationIdOf(request: Request): string {
  const applicationId = request.params.applicationId;
  if (typeof applicationId !== 'string' || !isPublicId('application', applicationId)) {
    throw new ApiError('not_found', 'No such application.');
  }
  return applicationId;
}

ethosStaffRouter.get(
  '/trust-safety/ethos/settings',
  ...requireStaffRole('security', 'policy'),
  async (_request, response) => {
    response.status(200).json(await readEthosSettings(getPostgresDatabase()));
  },
);

ethosStaffRouter.post(
  '/trust-safety/ethos/settings',
  ...requireStaffRole('security'),
  async (request, response) => {
    const change = parseOrThrow(SettingsChangeSchema, request.body, 'The change is not valid.');
    const dated = {
      ...change,
      nextCatalogEffectiveFrom: asDate(change.nextCatalogEffectiveFrom),
      art27RepresentativeAppointedAt: asDate(change.art27RepresentativeAppointedAt),
      dpiaClosedAt: asDate(change.dpiaClosedAt),
    };
    const patch = Object.fromEntries(
      Object.entries(dated).filter(([, value]) => value !== undefined),
    );
    response
      .status(200)
      .json(await changeEthosSettings(getPostgresDatabase(), patch, actorOf(request)));
  },
);

ethosStaffRouter.post(
  '/trust-safety/applications/:applicationId/ethos-terms',
  ...requireStaffRole('security'),
  async (request, response) => {
    const terms = parseOrThrow(EthosTermsSchema, request.body, 'The terms are not valid.');
    await recordTenantTerms(applicationIdOf(request), terms, actorOf(request));
    response.status(204).end();
  },
);

ethosStaffRouter.post(
  '/trust-safety/applications/:applicationId/ethos-fraud',
  ...requireStaffRole('security'),
  async (request, response) => {
    response.status(200).json(await recordFraudFinding(applicationIdOf(request), actorOf(request)));
  },
);
