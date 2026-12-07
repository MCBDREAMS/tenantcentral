// Shared Microsoft Graph helpers used by backend functions.
// Plain module — export only, no Deno.serve.

const GLOBAL_CLIENT_ID = Deno.env.get("AZURE_CLIENT_ID");
const GLOBAL_CLIENT_SECRET = Deno.env.get("AZURE_CLIENT_SECRET");

// Traffic is tagged so Microsoft can attribute these calls to this tool when it
// applies throttling limits.
const CLIENT_TAG = "TC-MIGRATE/1.0";
const RETRY_STATUS = [429, 503, 504];
const MAX_ATTEMPTS = 4;

function tagged(headers) {
  return { "X-ClientService-ClientTag": CLIENT_TAG, ...(headers || {}) };
}

function retryDelay(res, attempt) {
  const after = Number(res.headers.get("Retry-After"));
  if (Number.isFinite(after) && after > 0) return Math.min(after * 1000, 30000);
  return Math.min(500 * 2 ** attempt, 15000);
}

// Graph throttles with 429/503/504 and a Retry-After header. Every call goes
// through here so a throttled copy waits and retries instead of failing the task.
async function request(url, init) {
  const options = { ...(init || {}), headers: tagged(init?.headers) };
  let attempt = 0;
  for (;;) {
    const res = await fetch(url, options);
    if (!RETRY_STATUS.includes(res.status) || attempt >= MAX_ATTEMPTS - 1) return res;
    await new Promise((resolve) => setTimeout(resolve, retryDelay(res, attempt)));
    attempt++;
  }
}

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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph ${path} failed ${res.status}: ${err}`);
  }
  return res.json();
}

export async function graphGetBeta(token, path) {
  const res = await request(`https://graph.microsoft.com/beta${path}`, {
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
    const res = await request(url, { headers: { Authorization: `Bearer ${token}` } });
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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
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
  const res = await request(`https://graph.microsoft.com/v1.0${path}`, {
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
//   1. the per-tenant override stored on the Tenant record,
//   2. the global secret.
// Every inventory and portal function reads credentials through here.
export async function getTenantCreds(base44, azureTenantId) {
  let clientId = GLOBAL_CLIENT_ID;
  let clientSecret = GLOBAL_CLIENT_SECRET;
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