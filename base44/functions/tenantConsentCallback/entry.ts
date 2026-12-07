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

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

// Popup landing page: reports the outcome to the app window that opened it and
// closes itself, so the migration page keeps its state and just refreshes.
function popupPage({ ok, message, origin, returnTo }) {
  const payload = JSON.stringify({ type: 'tenant-consent', ok, message });
  const target = JSON.stringify(origin || APP_URL);
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tenant consent</title></head>
<body style="font-family:Inter,Arial,sans-serif;padding:32px;color:#1d283a">
<h1 style="font-size:18px;margin:0 0 8px">${ok ? 'Consent granted' : 'Consent not completed'}</h1>
<p id="note" style="font-size:14px;color:#65758b;margin:0 0 16px">${escapeHtml(message)}</p>
<p style="font-size:13px"><a href="${escapeHtml(returnTo)}">Return to the app</a></p>
<script>
(function () {
  var payload = ${payload};
  try {
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(payload, ${target});
      document.getElementById('note').textContent = 'Closing this window…';
      setTimeout(function () { window.close(); }, 400);
    }
  } catch (error) {}
})();
</script>
</body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function respond(payload, params) {
  if (!payload?.popup) return back(payload?.return_to, params);
  const ok = params.tenant_auth === 'ok';
  const message = ok
    ? 'Consent recorded. The permission status in the app now shows which application permissions are actually granted.'
    : params.tenant_auth === 'partial'
      ? `${params.missing || 'Some'} application permission(s) are still missing on the app registration.`
      : params.message || 'Admin consent was not granted for this tenant.';
  return popupPage({
    ok,
    message,
    origin: payload.app_origin || APP_URL,
    returnTo: payload.return_to || `${APP_URL}/MigrationHub`,
  });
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
    return respond(payload, {
      tenant_auth: 'error',
      side: payload.side,
      message: errorDescription || error,
    });
  }

  if (String(adminConsent).toLowerCase() !== 'true') {
    return respond(payload, {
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

  return respond(payload, {
    tenant_auth: permissions.ok ? 'ok' : 'partial',
    side: payload.side,
    missing: (permissions.missing || []).length,
  });
}