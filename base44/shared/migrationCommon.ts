// Shared helpers for the cross-tenant migration engine.
// Plain module — export only, no Deno.serve.

import { getAccessToken, getTenantCreds, graphGet } from "./graphClient.ts";

export const enc = (value: unknown) => encodeURIComponent(String(value ?? ""));

// Resolve a Graph access token for an Azure tenant (per-tenant credentials first,
// then the app's global app registration).
export async function tokenFor(base44, azureTenantId) {
  const { clientId, clientSecret } = await getTenantCreds(base44, azureTenantId);
  if (!clientId || !clientSecret) {
    throw new Error(
      `No app credentials available for tenant ${azureTenantId}. Add an Azure client id/secret on the tenant record or configure AZURE_CLIENT_ID / AZURE_CLIENT_SECRET.`,
    );
  }
  return await getAccessToken(azureTenantId, clientId, clientSecret);
}

const PWD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
export function generateTempPassword() {
  const bytes = new Uint32Array(18);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += PWD_CHARS[bytes[i] % PWD_CHARS.length];
  return `Tc!${out}9a`;
}

export function localPart(value) {
  const s = String(value || "");
  const at = s.indexOf("@");
  const raw = at > 0 ? s.slice(0, at) : s;
  return (raw.replace(/[^a-zA-Z0-9._-]/g, "") || "user").slice(0, 60);
}

export function rewriteUpn(upn, domain) {
  if (!domain) return upn;
  const s = String(upn || "");
  const at = s.indexOf("@");
  return `${at > 0 ? s.slice(0, at) : s}@${domain}`;
}

// Primary routable domain of the target tenant — used to rewrite source UPNs.
export async function targetDomain(token) {
  const data = await graphGet(token, "/domains?$select=id,isDefault,isVerified");
  const domains = (data.value || []).filter((d) => d.isVerified);
  const onmicrosoft = domains.find((d) => String(d.id).toLowerCase().endsWith(".onmicrosoft.com"));
  const def = domains.find((d) => d.isDefault);
  return (onmicrosoft || def || domains[0] || {}).id || "";
}

// Look a user up in the target tenant by UPN, then by mail address.
export async function findTargetUser(token, upn, mail) {
  const candidates = [upn, mail].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const user = await graphGet(
        token,
        `/users/${enc(candidate)}?$select=id,userPrincipalName,mail,displayName`,
      );
      if (user?.id) return user;
    } catch {
      // not found by this identifier — try the next one
    }
  }
  return null;
}

export function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function pushLog(log, entry) {
  log.push({ at: new Date().toISOString(), ...entry });
  return log;
}

export function encodePath(path) {
  return String(path || "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}