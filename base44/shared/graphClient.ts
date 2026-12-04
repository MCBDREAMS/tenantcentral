// Shared Microsoft Graph helpers used by backend functions.
// Plain module — export only, no Deno.serve.

const GLOBAL_CLIENT_ID = Deno.env.get("AZURE_CLIENT_ID");
const GLOBAL_CLIENT_SECRET = Deno.env.get("AZURE_CLIENT_SECRET");

export async function getAccessToken(tenantId, clientId, clientSecret) {
  const url = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope: "https://graph.microsoft.com/.default"
  });
  const res = await fetch(url, { method: "POST", body });
  const data = await res.json();
  if (!data.access_token) {
    throw new Error(`Token error for tenant ${tenantId}: ${data.error_description || JSON.stringify(data)}`);
  }
  return data.access_token;
}

export async function graphGet(token, path) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph ${path} failed ${res.status}: ${err}`);
  }
  return res.json();
}

export async function graphGetBeta(token, path) {
  const res = await fetch(`https://graph.microsoft.com/beta${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph beta ${path} failed ${res.status}: ${err}`);
  }
  return res.json();
}

// Fetches ALL pages from a Graph endpoint by following @odata.nextLink.
// Accepts either a relative path ("/users?...") or a full URL (existing nextLink).
export async function graphGetAll(token, urlOrPath) {
  let url = urlOrPath.startsWith("http") ? urlOrPath : `https://graph.microsoft.com/v1.0${urlOrPath}`;
  const allValues = [];
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Graph paginated fetch failed ${res.status}: ${err}`);
    }
    const data = await res.json();
    allValues.push(...(data.value || []));
    url = data["@odata.nextLink"] || null;
  }
  return allValues;
}

export async function graphPatch(token, path, body) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Graph PATCH ${path} failed: ${res.status} ${text}`);
  }
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

export async function graphPost(token, path, body, opts) {
  const o = opts || {};
  const headers = { Authorization: `Bearer ${token}` };
  if (!o.binary) headers["Content-Type"] = o.contentType || "application/json";
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method: "POST",
    headers,
    body: o.binary ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph POST ${path} failed ${res.status}: ${err}`);
  }
  if (o.raw) return res;
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

// POST with no request body — for Graph actions such as /domains/{id}/verify.
export async function graphPostAction(token, path) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph POST ${path} failed ${res.status}: ${err}`);
  }
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

export async function graphPut(token, path, body, contentType) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType || "application/json" },
    body,
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph PUT ${path} failed ${res.status}: ${err}`);
  }
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

export async function graphGetBytes(token, path) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph GET ${path} failed ${res.status}: ${err}`);
  }
  return await res.arrayBuffer();
}

// Look up the credentials for a tenant. Order of precedence:
//   1. a live SourceConnection — automatic app registration (admin consent), where only the
//      client id is stored and the secret comes from this app's environment,
//   2. the legacy per-tenant override stored on the Tenant record (kept working as-is),
//   3. the global secret.
// Every migration, inventory and portal function reads credentials through here, so the
// automatic connection is the single path new source tenants take.
export async function getTenantCreds(base44, azureTenantId) {
  let clientId = GLOBAL_CLIENT_ID;
  let clientSecret = GLOBAL_CLIENT_SECRET;
  try {
    const conns = await base44.asServiceRole.entities.SourceConnection.filter(
      { azure_tenant_id: azureTenantId, status: "live" },
      { sort: "-created_date", limit: 1 },
    );
    const conn = (Array.isArray(conns) ? conns : conns?.items || [])[0];
    if (conn?.client_id) return { clientId: conn.client_id, clientSecret };
  } catch (e) {
    console.warn("[graphClient] source connection lookup failed:", e.message);
  }
  try {
    const recs = await base44.asServiceRole.entities.Tenant.filter({ tenant_id: azureTenantId });
    const t = recs[0];
    if (t?.azure_client_id) clientId = t.azure_client_id;
    if (t?.azure_client_secret) clientSecret = t.azure_client_secret;
  } catch (e) {
    console.warn("[graphClient] per-tenant creds lookup failed:", e.message);
  }
  return { clientId, clientSecret };
}