import { createTenantContext, type TenantContext } from '../../db/tenantScope';

/**
 * The tenant control cases are filed under.
 *
 * No organization or application row exists for it, so no credential resolves to
 * it, no console or Trust & Safety read lists it, no webhook endpoint can be
 * registered for it and nothing it holds counts toward any figure. A case in it
 * is never counted by consensus and never publishes a decision.
 */
export const CONTROL_TENANT: TenantContext = createTenantContext(
  'org_crowdsource_controls',
  'app_crowdsource_controls',
);

export function isControlTenant(context: TenantContext): boolean {
  return context.applicationId === CONTROL_TENANT.applicationId;
}
