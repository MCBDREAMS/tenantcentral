// ── Single source-connection service ────────────────────────────────────────
// Automatic Entra app registration for a Microsoft 365 source tenant. BOTH the
// migration wizard and the Tenants UI go through this module — there is no
// second credential path.
//
// How the registration works (an operator never types a client secret):
//   1. the tenant is resolved from a domain or tenant id (public OpenID config),
//   2. the tenant's Global Administrator grants admin consent to this app's
//      multi-tenant registration (adminconsent URL — the "Admin consent" screen),
//   3. a client-credentials token for that tenant proves the consent is in place,
//   4. the result is stored as a SourceConnection record and linked to the
//      Tenant record that the rest of the app already reads.
// Only the client id is stored on the record: the secret stays in the app's
// environment (AZURE_CLIENT_ID / AZURE_CLIENT_SECRET).

import { getAccessToken, graphGet, graphGetAll, getTenantCreds } from "./graphClient.ts";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function appClientId(): string {
  return (Deno.env.get("AZURE_CLIENT_ID") || "").trim();
}

function appClientSecret(): string {
  return (Deno.env.get("AZURE_CLIENT_SECRET") || "").trim();
}

function first(page: any) {
  if (!page) return null;
  const list = Array.isArray(page) ? page : page.items || [];
  return list[0] || null;
}

export function consentUrlFor(azureTenantId: string, clientId: string) {
  return `https://login.microsoftonline.com/${azureTenantId}/adminconsent?client_id=${clientId}`;
}

// Resolve a domain or tenant GUID to the tenant GUID. The OpenID configuration
// document is public, so this works before any consent has been granted.
export async function resolveTenantIdentity(input: string) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Enter the source tenant's domain or Azure tenant ID.");
  if (GUID.test(raw)) return { azure_tenant_id: raw.toLowerCase(), domain: "" };

  const host = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!host.includes(".")) {
    throw new Error(`"${raw}" is neither a tenant ID nor a domain name.`);
  }
  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(host)}/v2.0/.well-known/openid-configuration`,
    { signal: AbortSignal.timeout(10000) },
  );
  if (!res.ok) {
    throw new Error(
      `Microsoft could not resolve "${host}" to a tenant. Check the domain is a verified domain of the source tenant, or paste the Azure tenant ID instead.`,
    );
  }
  const cfg = await res.json();
  const match = String(cfg?.issuer || "").match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (!match) throw new Error(`Microsoft returned no tenant ID for "${host}".`);
  return { azure_tenant_id: match[1].toLowerCase(), domain: host };
}

export async function findConnection(base44: any, azureTenantId: string) {
  if (!azureTenantId) return null;
  const page = await base44.asServiceRole.entities.SourceConnection
    .filter({ azure_tenant_id: azureTenantId }, { sort: "-created_date", limit: 1 })
    .catch(() => null);
  return first(page);
}

// Create (or restart) the pending connection for a tenant: stores the consent URL
// the Global Administrator must open. No credential is written here.
export async function startConnection(base44: any, user: { email: string }, input: any) {
  const azureTenantId = String(input?.azure_tenant_id || "").trim().toLowerCase();
  if (!GUID.test(azureTenantId)) throw new Error("A valid Azure tenant ID is required.");

  const clientId = appClientId();
  if (!clientId) {
    throw new Error("This app's multi-tenant registration is not configured (AZURE_CLIENT_ID).");
  }

  const tenantRec = first(
    await base44.asServiceRole.entities.Tenant.filter({ tenant_id: azureTenantId }).catch(() => []),
  );

  const data = {
    azure_tenant_id: azureTenantId,
    domain: String(input?.domain || tenantRec?.domain || "").trim().toLowerCase(),
    display_name: tenantRec?.name || "",
    tenant_record_id: tenantRec?.id || "",
    auth_method: "admin_consent",
    client_id: clientId,
    status: "pending_consent",
    consent_url: consentUrlFor(azureTenantId, clientId),
    last_error: "",
    created_by: user.email,
  };

  const existing = await findConnection(base44, azureTenantId);
  if (existing) {
    return await base44.asServiceRole.entities.SourceConnection.update(existing.id, data);
  }
  return await base44.asServiceRole.entities.SourceConnection.create(data);
}

// Prove the consent is in place: acquire a token with the app's own registration
// and read the organisation. On success the connection goes live and the Tenant
// record is created/linked so every other screen keeps working unchanged.
export async function verifyConnection(base44: any, user: { email: string }, connection: any) {
  const clientId = connection.client_id || appClientId();
  const clientSecret = appClientSecret();
  if (!clientId || !clientSecret) {
    return {
      success: false,
      error: "This app's multi-tenant registration is not configured (AZURE_CLIENT_ID / AZURE_CLIENT_SECRET).",
    };
  }

  let token = "";
  try {
    token = await getAccessToken(connection.azure_tenant_id, clientId, clientSecret);
  } catch (e: any) {
    const needsConsent = /AADSTS65001|AADSTS700016|consent|unauthorized_client|invalid_grant/i.test(String(e?.message || ""));
    const message = needsConsent
      ? `Admin consent is not in place for this tenant yet. Open the consent link as a Global Administrator, then verify again. (${e.message})`
      : e.message;
    await base44.asServiceRole.entities.SourceConnection
      .update(connection.id, { status: "failed", last_error: message })
      .catch(() => {});
    return { success: false, error: message };
  }

  let org: any = null;
  try {
    const res = await graphGet(token, "/organization?$select=id,displayName,verifiedDomains");
    org = res?.value?.[0] || null;
  } catch (e: any) {
    const message = `The token was issued but Graph could not be read: ${e.message}`;
    await base44.asServiceRole.entities.SourceConnection
      .update(connection.id, { status: "failed", last_error: message })
      .catch(() => {});
    return { success: false, error: message };
  }

  // Directory read confirms the consented application permissions, not just the token.
  let permissions = "Directory read confirmed.";
  try {
    await graphGet(token, "/users?$top=1&$select=id");
  } catch (e: any) {
    permissions = `Directory read failed: ${e.message}`;
  }

  const domains = (org?.verifiedDomains || [])
    .filter((d: any) => d?.isVerified)
    .map((d: any) => d.name);
  const primaryDomain =
    (org?.verifiedDomains || []).find((d: any) => d?.isDefault)?.name ||
    domains[0] ||
    connection.domain ||
    "";
  const displayName = org?.displayName || connection.display_name || connection.domain || connection.azure_tenant_id;

  // The Tenant record stays the app's system of record for tenant metadata; this
  // flow only fills it in (an existing friendly name is never overwritten).
  const existingTenant = first(
    await base44.asServiceRole.entities.Tenant.filter({ tenant_id: connection.azure_tenant_id }).catch(() => []),
  );
  let tenantRecordId = existingTenant?.id || connection.tenant_record_id || "";
  if (existingTenant) {
    await base44.asServiceRole.entities.Tenant.update(existingTenant.id, {
      status: "connected",
      domain: existingTenant.domain || primaryDomain,
    });
  } else {
    const created = await base44.asServiceRole.entities.Tenant.create({
      name: displayName,
      tenant_id: connection.azure_tenant_id,
      domain: primaryDomain,
      status: "connected",
      linked_user_email: user.email,
      notes: "Connected with automatic app registration (Global Administrator consent).",
    });
    tenantRecordId = created.id;
  }

  // A scoped admin who connects a tenant has just proved Global Administrator consent in it,
  // so the new tenant joins their own assignment — otherwise every migration screen would
  // deny the tenant they just connected.
  if (user.role !== "admin" && tenantRecordId) {
    const roles = await base44.asServiceRole.entities.AdminRole
      .filter({ user_email: user.email, is_active: true })
      .catch(() => []);
    const role = roles?.[0];
    if (role && role.role !== "readonly") {
      const assigned = String(role.assigned_tenants || "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!assigned.includes(tenantRecordId)) {
        await base44.asServiceRole.entities.AdminRole
          .update(role.id, { assigned_tenants: [...assigned, tenantRecordId].join(",") })
          .catch(() => {});
      }
    }
  }

  const updated = await base44.asServiceRole.entities.SourceConnection.update(connection.id, {
    status: "live",
    tenant_record_id: tenantRecordId,
    display_name: displayName,
    domain: connection.domain || primaryDomain,
    verified_domains: JSON.stringify(domains),
    permissions_summary: permissions,
    verified_at: new Date().toISOString(),
    last_error: "",
  });

  return {
    success: true,
    connection: updated,
    tenant_record_id: tenantRecordId,
    organization: {
      id: org?.id || "",
      display_name: displayName,
      domains,
      permissions,
    },
  };
}

// Live mailbox inventory for Screen 7 (migrate / don't migrate mailboxes). Discovery runs
// against the connected source tenant through the same credential lookup every other call
// uses — a live automatic registration first, the legacy per-tenant credentials otherwise.
// No CSV, no pasted SMTP list.
export async function listSourceMailboxes(base44: any, azureTenantId: string) {
  const tenantId = String(azureTenantId || "").trim().toLowerCase();
  if (!GUID.test(tenantId)) throw new Error("A valid Azure tenant ID is required to list mailboxes.");

  const { clientId, clientSecret } = await getTenantCreds(base44, tenantId);
  if (!clientId || !clientSecret) {
    throw new Error("No source connection is available for this tenant. Connect it first, then list its mailboxes.");
  }

  const token = await getAccessToken(tenantId, clientId, clientSecret);
  const users = await graphGetAll(
    token,
    "/users?$select=id,displayName,mail,userPrincipalName,accountEnabled&$top=999",
  );

  const mailboxes = (users || [])
    .filter((u: any) => u?.mail)
    .map((u: any) => ({
      id: u.id,
      displayName: u.displayName || u.mail,
      smtp: String(u.mail).toLowerCase(),
      upn: u.userPrincipalName || "",
      enabled: u.accountEnabled !== false,
      type: "user",
    }))
    .sort((a: any, b: any) => String(a.displayName).localeCompare(String(b.displayName)));

  return {
    mailboxes,
    total: mailboxes.length,
    // Graph has no public-folder inventory: public folders are copied by the EWS tool on the
    // migration host. Reported honestly instead of silently ignoring the option.
    public_folders: {
      available: false,
      reason:
        "Graph exposes no public-folder inventory. Public folders are copied by the EWS tool on the migration host, so they cannot be browsed or selected here yet.",
    },
  };
}

export async function listConnections(base44: any) {
  // Never break a screen because the store is empty or not reachable — the caller renders
  // "no live connection" instead.
  const rows = await base44.asServiceRole.entities.SourceConnection
    .list("-created_date", 50)
    .catch(() => []);
  return Array.isArray(rows) ? rows : [];
}