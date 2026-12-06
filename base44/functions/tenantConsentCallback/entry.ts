// Public endpoint: Microsoft redirects the tenant administrator here after the
// admin-consent screen. No app login is present on this request, so the tenant is
// identified from the signed state instead.
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { checkPermissions, saveConsent, verifyState } from '../../shared/tenantAuth.ts';

const APP_URL = 'https://tenant-central-legacy.base44.app';

function back(returnTo, params) {
  const url = new URL(returnTo || `${APP_URL}/MigrationHub`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  return Response.redirect(url.toString(), 302);
}

export default async function (req: Request): Promise<Response> {
  const url = new URL(req.url);
  const state = url.searchParams.get('state');
  const adminConsent = url.searchParams.get('admin_consent');
  const tenantReturned = url.searchParams.get('tenant') || '';
  const error = url.searchParams.get('error');
  const errorDescription = url.searchParams.get('error_description');

  let payload;
  try {
    payload = await verifyState(state);
  } catch (e) {
    return back(null, { tenant_auth: 'error', message: e.message });
  }

  if (error) {
    return back(payload.return_to, {
      tenant_auth: 'error',
      side: payload.side,
      message: errorDescription || error,
    });
  }

  if (String(adminConsent).toLowerCase() !== 'true') {
    return back(payload.return_to, {
      tenant_auth: 'error',
      side: payload.side,
      message: 'Admin consent was not granted for this tenant.',
    });
  }

  const base44 = createClientFromRequest(req);
  const permissions = await checkPermissions(base44, payload.azure_tenant_id);

  await saveConsent(base44, {
    azure_tenant_id: payload.azure_tenant_id,
    tenant_name: payload.tenant_name || '',
    project_id: payload.project_id || '',
    consented_by: payload.signed_in_by || '',
    consented_at: new Date().toISOString(),
    tenant_returned: tenantReturned,
    status: permissions.ok ? 'granted' : 'incomplete',
    granted_permissions: JSON.stringify(permissions.granted || []),
    missing_permissions: JSON.stringify(permissions.missing || []),
    error: permissions.error || '',
  });

  return back(payload.return_to, {
    tenant_auth: permissions.ok ? 'ok' : 'partial',
    side: payload.side,
    missing: (permissions.missing || []).length,
  });
}