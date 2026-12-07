// Tenant-level permission grant for migrations.
//
// The migration engine runs as the app registration (application permissions), so a
// tenant administrator signs in once per tenant and grants admin consent. Microsoft
// then issues app-only tokens that carry every permission the registration declares.
// The granted permissions are read back from the token's roles claim, so the UI can
// show exactly what is still missing.
//
// Plain module — export only, no Deno.serve.

import { getAccessToken, getTenantCreds, graphGet, graphGetAll, graphPatch, graphPost } from "./graphClient.ts";

const AUTHORITY = "https://login.microsoftonline.com";
const STATE_TTL_MS = 15 * 60 * 1000;

// Application permissions the cross-tenant workloads use.
export const REQUIRED_PERMISSIONS = [
  "User.ReadWrite.All",
  "Group.ReadWrite.All",
  "Directory.Read.All",
  "Domain.Read.All",
  "Mail.ReadWrite",
  "MailboxSettings.ReadWrite",
  "Sites.FullControl.All",
  "Files.ReadWrite.All",
  "Team.ReadBasic.All",
  "Team.Create",
  "TeamSettings.ReadWrite.All",
  "ChannelMessage.Read.All",
  "Teamwork.Migrate.All",
  "Reports.Read.All",
];

export const PERMISSION_AREAS = {
  "User.ReadWrite.All": "Azure AD users",
  "Group.ReadWrite.All": "Azure AD groups",
  "Directory.Read.All": "directory reads",
  "Domain.Read.All": "domains and DNS",
  "Mail.ReadWrite": "Exchange mailboxes",
  "MailboxSettings.ReadWrite": "mailbox settings and rules",
  "Sites.FullControl.All": "SharePoint sites",
  "Files.ReadWrite.All": "SharePoint files",
  "Team.ReadBasic.All": "Teams structure",
  "Team.Create": "Teams creation",
  "TeamSettings.ReadWrite.All": "Teams settings",
  "ChannelMessage.Read.All": "Teams message history",
  "Teamwork.Migrate.All": "Teams migration mode",
  "Reports.Read.All": "mailbox size report",
};

// The tenant administrator signs in here; Microsoft lists every permission the app
// registration declares and, once accepted, grants them tenant-wide.
export function adminConsentUrl({ tenantId, clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    scope: "https://graph.microsoft.com/.default",
    redirect_uri: redirectUri,
    state,
  });
  return `${AUTHORITY}/${tenantId}/v2.0/adminconsent?${params.toString()}`;
}

// ── signed state (no server-side session needed) ─────────────────────────────

function toBase64Url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const normalised = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function sign(value) {
  const secret = Deno.env.get("LICENSE_SECRET") || "tenant-central-consent";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(signature));
}

export async function signState(payload) {
  const body = toBase64Url(JSON.stringify({ ...payload, exp: Date.now() + STATE_TTL_MS }));
  return `${body}.${await sign(body)}`;
}

export async function verifyState(state) {
  const raw = String(state || "");
  const [body, signature] = raw.split(".");
  if (!body || !signature) throw new Error("Missing consent state");
  if ((await sign(body)) !== signature) throw new Error("Consent state could not be verified");
  const payload = JSON.parse(fromBase64Url(body));
  if (!payload.exp || payload.exp < Date.now()) throw new Error("Consent link expired — start again");
  return payload;
}

// ── permission verification ──────────────────────────────────────────────────

export function decodeRoles(accessToken) {
  try {
    const claims = JSON.parse(fromBase64Url(String(accessToken).split(".")[1]));
    return Array.isArray(claims.roles) ? claims.roles : [];
  } catch {
    return [];
  }
}

// Reads the app-only token for the tenant and compares its granted roles with the
// permissions the migration workloads need.
export async function checkPermissions(base44, azureTenantId) {
  const { clientId, clientSecret } = await getTenantCreds(base44, azureTenantId);
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      error: "No app registration client id/secret is configured for this tenant",
      granted: [],
      missing: REQUIRED_PERMISSIONS,
    };
  }
  try {
    const token = await getAccessToken(azureTenantId, clientId, clientSecret);
    const granted = decodeRoles(token);
    const missing = REQUIRED_PERMISSIONS.filter((permission) => !granted.includes(permission));
    return { ok: missing.length === 0, granted, missing, error: "" };
  } catch (e) {
    return { ok: false, error: e.message, granted: [], missing: REQUIRED_PERMISSIONS };
  }
}

// ── automatic grant ──────────────────────────────────────────────────────────
//
// Tries to add the missing application permissions to the app registration and
// grant tenant-wide consent with the app's own app-only token. Microsoft allows
// this only when the registration already holds Application.ReadWrite.All (or is
// an owner of itself) and AppRoleAssignment.ReadWrite.All; otherwise it answers
// 403 and those two have to be granted once by an administrator. That bootstrap
// is reported back as `bootstrap` so the UI can say exactly what is blocking it.

const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";

function isForbidden(error) {
  return /(^|\D)403(\D|$)/.test(String(error?.message || ""));
}

export async function autoGrantPermissions(base44, azureTenantId) {
  const empty = (error, bootstrap = []) => ({
    ok: false,
    error,
    bootstrap,
    added: [],
    assigned: [],
    still_missing: REQUIRED_PERMISSIONS,
  });

  const { clientId, clientSecret } = await getTenantCreds(base44, azureTenantId);
  if (!clientId || !clientSecret) {
    return empty("No app registration client id/secret is configured for this tenant");
  }

  let token;
  try {
    token = await getAccessToken(azureTenantId, clientId, clientSecret);
  } catch (e) {
    return empty(e.message);
  }

  const missing = REQUIRED_PERMISSIONS.filter((permission) => !decodeRoles(token).includes(permission));
  if (!missing.length) {
    return { ok: true, error: "", bootstrap: [], added: [], assigned: [], still_missing: [] };
  }

  let graphSp;
  let app;
  try {
    [graphSp, app] = await Promise.all([
      graphGet(token, `/servicePrincipals(appId='${GRAPH_APP_ID}')`),
      graphGet(token, `/applications(appId='${clientId}')`),
    ]);
  } catch (e) {
    return empty(
      `Could not read the app registration: ${e.message}`,
      isForbidden(e) ? ["Application.ReadWrite.All"] : [],
    );
  }

  const roles = (graphSp.appRoles || []).filter((role) => (role.allowedMemberTypes || []).includes("Application"));
  const byName = new Map(roles.map((role) => [role.value, role]));

  // Rebuild requiredResourceAccess, keeping every other API entry untouched.
  const required = (app.requiredResourceAccess || []).map((entry) => ({
    resourceAppId: entry.resourceAppId,
    resourceAccess: (entry.resourceAccess || []).map((access) => ({ id: access.id, type: access.type })),
  }));
  let graphEntry = required.find((entry) => entry.resourceAppId === GRAPH_APP_ID);
  if (!graphEntry) {
    graphEntry = { resourceAppId: GRAPH_APP_ID, resourceAccess: [] };
    required.push(graphEntry);
  }

  const added = [];
  const wanted = [];
  for (const name of missing) {
    const role = byName.get(name);
    if (!role) continue;
    wanted.push(role);
    if (!graphEntry.resourceAccess.some((access) => access.id === role.id)) {
      graphEntry.resourceAccess.push({ id: role.id, type: "Role" });
      added.push(name);
    }
  }
  if (!wanted.length) {
    return empty("None of the missing permission names exist on Microsoft Graph");
  }

  if (added.length) {
    try {
      await graphPatch(token, `/applications/${app.id}`, { requiredResourceAccess: required });
    } catch (e) {
      return empty(
        `Microsoft refused to add the permissions to the app registration: ${e.message}`,
        isForbidden(e) ? ["Application.ReadWrite.All"] : [],
      );
    }
  }

  // The client service principal must exist before consent can be assigned.
  let clientSp = null;
  try {
    clientSp = await graphGet(token, `/servicePrincipals(appId='${clientId}')`);
  } catch (e) {
    if (isForbidden(e)) {
      return empty(
        `Could not read the app's service principal: ${e.message}`,
        ["AppRoleAssignment.ReadWrite.All"],
      );
    }
  }
  if (!clientSp) {
    try {
      clientSp = await graphPost(token, "/servicePrincipals", { appId: clientId });
    } catch (e) {
      return empty(
        `Could not create the app's service principal in this tenant: ${e.message}`,
        isForbidden(e) ? ["Application.ReadWrite.All"] : [],
      );
    }
  }

  let existing = [];
  try {
    existing = await graphGetAll(token, `/servicePrincipals/${graphSp.id}/appRoleAssignedTo`);
  } catch (e) {
    return empty(
      `Could not read the existing consent assignments: ${e.message}`,
      isForbidden(e) ? ["AppRoleAssignment.ReadWrite.All"] : [],
    );
  }
  const have = new Set(
    existing.filter((assignment) => assignment.principalId === clientSp.id).map((assignment) => assignment.appRoleId),
  );

  const assigned = [];
  let consentError = "";
  let consentBlocked = false;
  for (const role of wanted) {
    if (have.has(role.id)) {
      assigned.push(role.value);
      continue;
    }
    try {
      await graphPost(token, `/servicePrincipals/${graphSp.id}/appRoleAssignedTo`, {
        principalId: clientSp.id,
        resourceId: graphSp.id,
        appRoleId: role.id,
      });
      assigned.push(role.value);
    } catch (e) {
      consentError = e.message;
      consentBlocked = isForbidden(e);
      if (consentBlocked) break;
    }
  }

  const after = await checkPermissions(base44, azureTenantId);
  return {
    ok: after.missing.length === 0,
    error: consentError,
    bootstrap: consentBlocked ? ["AppRoleAssignment.ReadWrite.All"] : [],
    added,
    assigned,
    still_missing: after.missing,
  };
}

export async function saveConsent(base44, record) {
  const existing = await base44.asServiceRole.entities.TenantConsent.filter({
    azure_tenant_id: record.azure_tenant_id,
  }).catch(() => []);
  if (existing[0]) {
    return await base44.asServiceRole.entities.TenantConsent.update(existing[0].id, record);
  }
  return await base44.asServiceRole.entities.TenantConsent.create(record);
}

export async function readConsent(base44, azureTenantId) {
  const records = await base44.asServiceRole.entities.TenantConsent.filter({
    azure_tenant_id: azureTenantId,
  }).catch(() => []);
  return records[0] || null;
}