import { createClientFromRequest } from 'npm:@base44/sdk@0.8.20';
import { authorizeAdminAction, authorizePlatformAdmin } from '../../shared/rbacCheck.ts';
import { encryptSecret } from '../../shared/secretCrypto.ts';
import { getTenantCreds } from '../../shared/graphClient.ts';

const GLOBAL_CLIENT_ID = Deno.env.get("AZURE_CLIENT_ID");
const GLOBAL_CLIENT_SECRET = Deno.env.get("AZURE_CLIENT_SECRET");

async function upsertTenantSecret(base44, { tenantRecordId, azureTenantId, clientSecret }) {
  const secretEnc = await encryptSecret(clientSecret);
  const existing = await base44.asServiceRole.entities.TenantSecret.filter({
    tenant_record_id: tenantRecordId,
  }).catch(() => []);

  if (!secretEnc) {
    // Explicit clear — remove stored secret rows.
    for (const row of existing) {
      await base44.asServiceRole.entities.TenantSecret.delete(row.id);
    }
    return;
  }

  if (existing[0]) {
    await base44.asServiceRole.entities.TenantSecret.update(existing[0].id, {
      azure_tenant_id: azureTenantId,
      secret_enc: secretEnc,
    });
  } else {
    await base44.asServiceRole.entities.TenantSecret.create({
      tenant_record_id: tenantRecordId,
      azure_tenant_id: azureTenantId,
      secret_enc: secretEnc,
    });
  }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json();
    const { action, tenant_id, client_id, client_secret, link_user_email, tenant_record_id } = body;

    // ── Authorization: connection tests reveal org/tenant info — require admin/scoped role ──
    const denied = await authorizeAdminAction(base44, user, [tenant_id]);
    if (denied) return denied;

    const effectiveClientId = client_id || GLOBAL_CLIENT_ID;
    let effectiveClientSecret = client_secret || GLOBAL_CLIENT_SECRET;
    // If the UI omitted the secret, fall back to the encrypted store / global.
    if (!client_secret && tenant_id) {
      try {
        const stored = await getTenantCreds(base44, tenant_id);
        if (stored.clientSecret) effectiveClientSecret = stored.clientSecret;
      } catch (_) { /* keep env fallback */ }
    }

    // ── Test connection credentials ───────────────────────────────────────────
    if (action === "test_connection") {
      const url = `https://login.microsoftonline.com/${tenant_id}/oauth2/v2.0/token`;
      const tokenRes = await fetch(url, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: effectiveClientId,
          client_secret: effectiveClientSecret,
          scope: "https://graph.microsoft.com/.default"
        })
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        return Response.json({ success: false, error: tokenData.error_description || "Authentication failed" });
      }

      // Get tenant info to confirm
      const infoRes = await fetch("https://graph.microsoft.com/v1.0/organization?$select=displayName,verifiedDomains,id", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      const info = await infoRes.json();
      const org = info.value?.[0];

      return Response.json({ success: true, org_name: org?.displayName, org_id: org?.id });
    }

    // ── Persist client id on Tenant + encrypted secret on admin-only TenantSecret ──
    if (action === "save_credentials") {
      const platformDenied = await authorizePlatformAdmin(base44, user);
      if (platformDenied) return platformDenied;
      if (!tenant_record_id) {
        return Response.json({ error: "tenant_record_id is required" }, { status: 400 });
      }

      const tenant = await base44.asServiceRole.entities.Tenant.get(tenant_record_id).catch(() => null);
      if (!tenant) return Response.json({ error: "Tenant not found" }, { status: 404 });

      const patch = {
        status: body.status || tenant.status || "connected",
      };
      if (client_id) patch.azure_client_id = client_id;
      // Never write azure_client_secret onto Tenant — linked users can read that entity.
      await base44.asServiceRole.entities.Tenant.update(tenant_record_id, patch);

      if (typeof client_secret === "string" && client_secret.length > 0) {
        await upsertTenantSecret(base44, {
          tenantRecordId: tenant_record_id,
          azureTenantId: tenant.tenant_id,
          clientSecret: client_secret,
        });
      }

      return Response.json({ success: true });
    }

    // ── Link a user to this tenant (restrict access) ──────────────────────────
    if (action === "link_user") {
      if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

      // Find the user to link
      const appUsers = await base44.asServiceRole.entities.User.list();
      const targetUser = appUsers.find(u => u.email?.toLowerCase() === link_user_email?.toLowerCase());
      if (!targetUser) return Response.json({ success: false, error: `User '${link_user_email}' not found in the app. They must be invited first.` });

      // Upsert AdminRole - restrict to this tenant only
      const existing = await base44.asServiceRole.entities.AdminRole.filter({ user_email: link_user_email });
      if (existing.length > 0) {
        await base44.asServiceRole.entities.AdminRole.update(existing[0].id, {
          assigned_tenants: tenant_record_id,
          allowed_sections: "entra,intune,security,scripts,export",
          role: "readonly",
          is_active: true,
        });
      } else {
        await base44.asServiceRole.entities.AdminRole.create({
          user_email: link_user_email,
          role: "readonly",
          assigned_tenants: tenant_record_id,
          allowed_sections: "entra,intune,security,scripts,export",
          is_active: true,
        });
      }

      // Also store the linked user on the tenant record
      await base44.asServiceRole.entities.Tenant.update(tenant_record_id, {
        linked_user_email: link_user_email
      });

      return Response.json({ success: true });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});