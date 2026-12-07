import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { authorizeAdminAction } from '../../shared/rbacCheck.ts';
import { getTenantCreds } from '../../shared/graphClient.ts';
import {
  adminConsentUrl,
  autoGrantPermissions,
  checkPermissions,
  readConsent,
  signState,
  REQUIRED_PERMISSIONS,
  PERMISSION_AREAS,
} from '../../shared/tenantAuth.ts';

const APP_URL = 'https://tenant-central-legacy.base44.app';
const REDIRECT_URI = `${APP_URL}/functions/tenantConsentCallback`;

function sideTenant(project, side) {
  return side === 'target'
    ? { azure_tenant_id: project.target_azure_tenant_id, tenant_name: project.target_tenant_name }
    : { azure_tenant_id: project.source_azure_tenant_id, tenant_name: project.source_tenant_name };
}

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '');
    const projectId = String(body?.project_id || '');
    if (!projectId) return Response.json({ error: 'project_id is required' }, { status: 400 });

    const project = await base44.entities.MigrationProject.get(projectId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!project) return Response.json({ error: 'Migration project not found' }, { status: 404 });

    const denied = await authorizeAdminAction(base44, user, [
      project.source_azure_tenant_id,
      project.target_azure_tenant_id,
    ]);
    if (denied) return denied;

    // ── Build the tenant admin-consent link ─────────────────────────────────
    if (action === 'start') {
      const side = body?.side === 'target' ? 'target' : 'source';
      const { azure_tenant_id, tenant_name } = sideTenant(project, side);
      if (!azure_tenant_id) {
        return Response.json({ error: `The ${side} tenant has no Azure tenant id` }, { status: 400 });
      }
      const { clientId } = await getTenantCreds(base44, azure_tenant_id);
      if (!clientId) {
        return Response.json(
          { error: `No app registration client id is configured for the ${side} tenant` },
          { status: 400 },
        );
      }
      // The consent screen runs in a popup when the browser allows it, so the
      // callback posts the outcome back to the app instead of navigating away.
      const headerOrigin = (() => {
        try {
          return new URL(req.headers.get('X-Base44-App-Url') || '').origin;
        } catch {
          return '';
        }
      })();
      const requestedOrigin = (() => {
        try {
          return new URL(String(body?.return_to || '')).origin;
        } catch {
          return '';
        }
      })();
      const appOrigin = /^https:\/\//.test(requestedOrigin)
        ? requestedOrigin
        : /^https:\/\//.test(headerOrigin)
          ? headerOrigin
          : APP_URL;
      let returnTo = `${APP_URL}/MigrationHub`;
      try {
        const requested = new URL(String(body?.return_to || ''));
        if (requested.origin === appOrigin || requested.origin === APP_URL) returnTo = requested.toString();
      } catch {
        // keep the app default
      }
      const state = await signState({
        project_id: projectId,
        side,
        azure_tenant_id,
        tenant_name: tenant_name || '',
        signed_in_by: user.email,
        return_to: returnTo,
        popup: body?.popup === true,
        app_origin: appOrigin,
      });
      return Response.json({
        consent_url: adminConsentUrl({
          tenantId: azure_tenant_id,
          clientId,
          redirectUri: REDIRECT_URI,
          state,
        }),
        redirect_uri: REDIRECT_URI,
      });
    }

    // ── Add the missing permissions and grant consent with the app's token ───
    if (action === 'auto_grant') {
      const side = body?.side === 'target' ? 'target' : 'source';
      const { azure_tenant_id } = sideTenant(project, side);
      if (!azure_tenant_id) {
        return Response.json({ error: `The ${side} tenant has no Azure tenant id` }, { status: 400 });
      }
      const result = await autoGrantPermissions(base44, azure_tenant_id);
      return Response.json(result);
    }

    // ── Consent + live permission status for both sides ─────────────────────
    if (action === 'status') {
      const sides = {};
      for (const side of ['source', 'target']) {
        const { azure_tenant_id, tenant_name } = sideTenant(project, side);
        if (!azure_tenant_id) {
          sides[side] = { side, tenant_name: tenant_name || '', status: 'unconfigured' };
          continue;
        }
        const [consent, permissions, creds] = await Promise.all([
          readConsent(base44, azure_tenant_id),
          checkPermissions(base44, azure_tenant_id),
          getTenantCreds(base44, azure_tenant_id),
        ]);
        sides[side] = {
          side,
          tenant_name: tenant_name || '',
          azure_tenant_id,
          client_id: creds.clientId || '',
          consented_at: consent?.consented_at || '',
          consented_by: consent?.consented_by || '',
          tenant_returned: consent?.tenant_returned || '',
          status: permissions.ok ? 'granted' : consent ? 'incomplete' : 'none',
          permissions,
        };
      }
      return Response.json({
        sides,
        redirect_uri: REDIRECT_URI,
        required: REQUIRED_PERMISSIONS,
        areas: PERMISSION_AREAS,
      });
    }

    return Response.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}