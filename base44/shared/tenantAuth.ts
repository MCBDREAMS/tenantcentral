// Tenant-level permission grant for migrations.
//
// The migration engine runs as the app registration (application permissions), so a
// tenant administrator signs in once per tenant and grants admin consent. Microsoft
// then issues app-only tokens that carry every permission the registration declares.
// The granted permissions are read back from the token's roles claim, so the UI can
// show exactly what is still missing.
//
// Plain module — export only, no Deno.serve.

import { getAccessToken, getTenantCreds } from "./graphClient.ts";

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
  "ChannelMessage.Send",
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
  "ChannelMessage.Send": "Teams message import",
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