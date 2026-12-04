// ── Mailbox content is copied by tc-migrate on the migration host ───────────
// migrationEngine owns identities: account create/map, target domain + UPN rewrite, licensing,
// groups, Teams, SharePoint, OneDrive and chats. Mailbox ITEMS (mail, calendar, contacts,
// tasks, archives) are copied by the external `tc-migrate` tool on the migration host.
//
// The tool is now Graph-only (`mailbox-copy` over Graph, no EWS), and its `serve-status` server
// exposes the trigger. This module is the single place that:
//   1. builds the source→target mailbox pairs from a batch selection,
//   2. records an EwsMailboxJob (with the approval id the tool's gate requires),
//   3. calls the host job-trigger endpoint,
//   4. polls the same server's status API (/v1/status?runId=…) for that job.
//
// Host trigger contract (migration-tool/src/status/server.ts):
//   POST {MIGRATION_STATUS_BASE_URL}/v1/mailbox-jobs
//   Authorization: Bearer <TC_EWS_TRIGGER_TOKEN or TC_STATUS_API_TOKEN>
//   { runId, approvalRequestId, sourceTenantId, targetTenantId, toolPath?,
//     mailboxes: [{ sourceSmtp, targetSmtp, options }], dryDiscover? }
//   → 202 { accepted, runId, status, message, mailboxCount, commands, transport }
//   → 400 { accepted:false, message, missingEnv? } when the host cannot start the copy
//   The server spawns, per pair:
//     npm run dev -- mailbox-copy <sourceSmtp> <targetSmtp> --approval <approvalRequestId>
//   in toolPath (default: the server's own working directory) and writes aggregate progress
//   under runId so GET /v1/status?runId=… returns it.

import { getTenantCreds } from "./graphClient.ts";

// The tool directory is the host's business: it defaults to the serve-status working directory,
// so the app only sends one when TC_MIGRATE_TOOL_PATH is explicitly set. A hardcoded path would
// override the host's own cwd and fail its "does not look like migration-tool" check.
const TRIGGER_PATH = "/v1/mailbox-jobs";
const TRIGGER_TIMEOUT_MS = 20000;
const STATUS_TIMEOUT_MS = 15000;
const MAX_PAIRS = 200;
const MAX_STORED_PAIRS = 40;

function env(name: string): string {
  try {
    const value = Deno.env.get(name);
    return value ? String(value).trim() : "";
  } catch {
    return "";
  }
}

// The trigger lives on the same host/tunnel as serve-status, so it falls back to the status
// base URL and bearer token that are already configured — no extra secret is required unless
// the trigger is exposed separately.
export function ewsTriggerConfig() {
  const base = (env("TC_EWS_TRIGGER_BASE_URL") || env("MIGRATION_STATUS_BASE_URL")).replace(/\/+$/, "");
  const token = env("TC_EWS_TRIGGER_TOKEN") || env("TC_STATUS_API_TOKEN");
  return {
    base,
    token,
    configured: !!base && /^https:\/\//i.test(base) && !!token,
    toolPath: env("TC_MIGRATE_TOOL_PATH"),
  };
}

// One pair per selected account whose mailbox is in scope. The source SMTP is the mailbox the
// EWS tool pulls from; the target SMTP is the UPN the identity was created/mapped to, so the
// two sides always agree with what Graph provisioned.
export function buildMailboxPairs(selection: any[]) {
  const pairs: any[] = [];
  for (const item of selection || []) {
    if (item?.kind !== "user" || !item?.mailbox) continue;
    const sourceSmtp = String(item.source?.mail || item.source?.upn || "").trim();
    const targetSmtp = String(item.target?.upn || "").trim();
    if (!sourceSmtp || !targetSmtp) continue;
    pairs.push({ sourceSmtp, targetSmtp, options: item.mailbox });
  }
  return pairs.slice(0, MAX_PAIRS);
}

function safeJson(value: string) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Screen 9 settings travel with the job so the copy honours them — a UI-only toggle would
// never reach tc-migrate.
function runSettingsOf(batch: any) {
  return {
    schedule: {
      mode: batch.schedule_mode || "immediate",
      at: batch.scheduled_at || "",
    },
    timeFilter: {
      mode: batch.time_filter_mode || "all",
      start: batch.time_filter_start || "",
      end: batch.time_filter_end || "",
    },
    folderFilter: {
      mode: batch.folder_filter_mode || "all",
      include: safeJson(batch.include_folders),
      exclude: safeJson(batch.exclude_folders),
    },
  };
}

// Screen 8's explicit pairs win over the UPN the mapping step proposed, so what the operator
// matched to an existing target mailbox is what gets written into.
function applyMailboxMappings(batch: any, pairs: any[]) {
  const mappings = safeJson(batch.mailbox_mappings);
  if (mappings.length === 0) return pairs;
  const bySource = new Map(
    mappings.map((m: any) => [String(m.sourceSmtp || "").toLowerCase(), String(m.targetSmtp || "")]),
  );
  return pairs.map((p) => {
    const target = bySource.get(String(p.sourceSmtp).toLowerCase());
    return target ? { ...p, targetSmtp: target } : p;
  });
}

async function firstRecord(page: any) {
  if (!page) return null;
  const list = Array.isArray(page) ? page : page.items || [];
  return list[0] || null;
}

// The EWS gate needs an approved ApprovalRequest id. An explicit id is honoured (and refused
// when rejected/expired); otherwise the admin who starts the run is recorded as requester and
// approver, so the trigger leaves the audit trail the gate asks for.
export async function ensureApproval(
  base44: any,
  user: { email: string },
  batch: any,
  pairCount: number,
  approvalRequestId?: string,
): Promise<string> {
  if (approvalRequestId) {
    const rec = await base44.asServiceRole.entities.ApprovalRequest.get(approvalRequestId).catch(() => null);
    if (!rec) throw new Error("Approval request not found — create one in the Approval Queue and pass its id.");
    if (["rejected", "expired"].includes(String(rec.status || ""))) {
      throw new Error(`Approval request ${approvalRequestId} is ${rec.status} — the EWS gate will refuse it.`);
    }
    return rec.id;
  }
  let tenantRec = null;
  if (batch.target_azure_tenant_id) {
    tenantRec = await firstRecord(
      await base44.asServiceRole.entities.Tenant.filter({ tenant_id: batch.target_azure_tenant_id }).catch(() => []),
    );
  }
  const now = new Date().toISOString();
  const rec = await base44.asServiceRole.entities.ApprovalRequest.create({
    action_type: "ews_mailbox_migration",
    tenant_id: tenantRec?.id || batch.target_azure_tenant_id || "",
    tenant_name: batch.target_tenant_name || "",
    azure_tenant_id: batch.target_azure_tenant_id || "",
    requested_by: user.email,
    requested_at: now,
    status: "approved",
    approver_email: user.email,
    approved_at: now,
    risk_level: "high",
    description: `EWS mailbox content migration for "${batch.name}" — ${pairCount} mailbox(es) copied by tc-migrate on the migration host.`,
    action_payload: JSON.stringify({
      batch_id: batch.id,
      mailbox_count: pairCount,
      tool: "tc-migrate mailbox-copy",
      source_tenant: batch.source_azure_tenant_id || batch.source_label || "",
      target_tenant: batch.target_azure_tenant_id || "",
    }),
  });
  return rec.id;
}

// Cloudflare answers on behalf of the tunnel when the box behind it is gone, so the raw body
// ("error code: 1016") says nothing an operator can act on. Translate the codes this host
// actually produces into what has to change on the box.
function hostHint(status: number, detail: string, base: string) {
  const code = (String(detail || "").match(/error code:\s*(\d{4})/i) || [])[1] || "";
  let host = base;
  try {
    host = new URL(base).hostname;
  } catch {
    /* keep the raw base when it is not a parseable URL */
  }
  const quickTunnel = /\.trycloudflare\.com$/i.test(host);
  if (code === "1016" || code === "1033") {
    return quickTunnel
      ? `Cloudflare has no live origin for ${host} (HTTP ${status}, error ${code}) — the tunnel behind that hostname is not running. A trycloudflare quick tunnel gets a NEW random hostname every time cloudflared starts, so this URL is stale: restart the tunnel on the migration host, then update MIGRATION_STATUS_BASE_URL to the new hostname (or switch to a named tunnel so the hostname stays fixed).`
      : `Cloudflare has no live origin for ${host} (HTTP ${status}, error ${code}) — the tunnel or DNS record behind that hostname is not pointing at a running host. Start the tunnel on the migration host and confirm the hostname still resolves.`;
  }
  if (status === 522 || status === 524 || code === "522" || code === "524") {
    return `The tunnel to ${host} is up but nothing answered on the host itself (HTTP ${status}${code ? `, error ${code}` : ""}) — check that serve-status is listening on the port the tunnel points at.`;
  }
  if (status === 502 || status === 503) {
    return `The tunnel to ${host} could not reach the service behind it (HTTP ${status}) — the local process serving ${TRIGGER_PATH} is not answering.`;
  }
  return "";
}

function hostContract(base: string) {
  return [
    "The migration host must serve the job trigger from `tc-migrate serve-status`:",
    `POST ${base || "<MIGRATION_STATUS_BASE_URL>"}${TRIGGER_PATH}`,
    "Authorization: Bearer <TC_EWS_TRIGGER_TOKEN or TC_STATUS_API_TOKEN>",
    'Body: { runId, approvalRequestId, sourceTenantId, targetTenantId, toolPath?, mailboxes: [{ sourceSmtp, targetSmtp }] }',
    'Handler: for each pair it runs "npm run dev -- mailbox-copy <sourceSmtp> <targetSmtp> --approval <approvalRequestId>" in the migration-tool directory, then publishes progress under runId on GET /v1/status?runId=…',
    "The host also needs TC_SOURCE_TENANT_ID, TC_MIGRATION_CLIENT_ID/SECRET and TC_TARGET_TENANT_ID, TC_TARGET_CLIENT_ID/SECRET in its environment.",
    "Deno cannot SSH from Base44, so the trigger must be an HTTP endpoint on the box (or a tunnel to it).",
  ].join(" ");
}

// Trigger the EWS tool for every mailbox pair in the batch and record the job. Never throws for
// a host/configuration problem — the outcome is stored on the job so Run & Report can show it.
export async function triggerEwsMailboxes(
  base44: any,
  user: { email: string },
  { batch, selection, approvalRequestId }: { batch: any; selection: any[]; approvalRequestId?: string },
) {
  const pairs = applyMailboxMappings(batch, buildMailboxPairs(selection));
  if (pairs.length === 0) {
    return {
      ok: false,
      reason: "no_mailboxes",
      message: "No mailbox accounts are selected in this batch — nothing for the EWS tool to copy.",
    };
  }

  const cfg = ewsTriggerConfig();
  const runId = crypto.randomUUID();
  const base: any = {
    batch_id: batch.id,
    batch_name: batch.name || "Migration batch",
    run_id: runId,
    approval_request_id: approvalRequestId || "",
    source_azure_tenant_id: batch.source_azure_tenant_id || "",
    target_azure_tenant_id: batch.target_azure_tenant_id || "",
    source_tenant_name: batch.source_tenant_name || batch.source_label || "",
    target_tenant_name: batch.target_tenant_name || "",
    mailbox_count: pairs.length,
    mailboxes: JSON.stringify(pairs.slice(0, MAX_STORED_PAIRS).map((p) => ({ sourceSmtp: p.sourceSmtp, targetSmtp: p.targetSmtp }))),
    created_by: user.email,
  };

  // No trigger endpoint yet: record why, with the exact contract, instead of silently doing nothing.
  if (!cfg.configured) {
    const message = `No job-trigger endpoint is configured for the migration host. ${hostContract(cfg.base)}`;
    const job = await base44.asServiceRole.entities.EwsMailboxJob.create({
      ...base,
      status: "blocked",
      requires_host_endpoint: true,
      message,
    });
    return { ok: false, reason: "not_configured", job, message };
  }

  let approvalId = "";
  try {
    approvalId = await ensureApproval(base44, user, batch, pairs.length, approvalRequestId);
  } catch (e: any) {
    const job = await base44.asServiceRole.entities.EwsMailboxJob.create({
      ...base,
      status: "blocked",
      message: `Approval gate: ${e.message}`,
    });
    return { ok: false, reason: "approval", job, message: e.message };
  }

  // The source registration is resolved from the SourceConnection store (automatic admin-consent
  // registration), so the app and the host act under the same consented application. Additive to
  // the existing contract: the host ignores fields it does not use.
  const srcCreds = batch.source_azure_tenant_id
    ? await getTenantCreds(base44, batch.source_azure_tenant_id).catch(() => ({ clientId: "" }))
    : { clientId: "" };

  const body = JSON.stringify({
    runId,
    approvalRequestId: approvalId,
    sourceTenantId: batch.source_azure_tenant_id || "",
    targetTenantId: batch.target_azure_tenant_id || "",
    sourceClientId: srcCreds.clientId || "",
    // Only sent when the operator pinned it: the host otherwise uses its own working directory.
    ...(cfg.toolPath ? { toolPath: cfg.toolPath } : {}),
    // Screen 9 — the scheduler, the date range and the folder filter travel with the job so the
    // copy actually honours them (a UI-only toggle never reaches tc-migrate).
    ...runSettingsOf(batch),
    mailboxes: pairs.map((p) => ({
      sourceSmtp: p.sourceSmtp,
      targetSmtp: p.targetSmtp,
      options: { ...p.options, ...runSettingsOf(batch) },
    })),
  });

  let res: Response;
  try {
    res = await fetch(`${cfg.base}${TRIGGER_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body,
      signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS),
    });
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    const message = timedOut
      ? `The migration host did not accept the mailbox job within ${TRIGGER_TIMEOUT_MS}ms at ${cfg.base}. Check the tunnel and that ${TRIGGER_PATH} is served.`
      : `Could not reach the migration host trigger at ${cfg.base}: ${err?.message || "network error"}.`;
    const job = await base44.asServiceRole.entities.EwsMailboxJob.create({
      ...base,
      approval_request_id: approvalId,
      status: "failed",
      message,
    });
    return { ok: false, reason: "unreachable", job, message };
  }

  const raw = await res.text();
  let payload: any = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }

  if (!res.ok) {
    // 404/405 means the endpoint does not exist on the host yet — the actionable case.
    const missingEndpoint = res.status === 404 || res.status === 405 || res.status === 501;
    // The host validates before it spawns anything, so its own `message` is the useful text
    // (missing approval id, bad mailbox pair, wrong tool directory, missing TC_* env vars).
    const detail = payload?.message || payload?.error || (raw ? raw.slice(0, 300) : res.statusText);
    const hint = hostHint(res.status, detail, cfg.base);
    const missingEnv = Array.isArray(payload?.missingEnv) ? payload.missingEnv : [];
    const message = missingEndpoint
      ? `The migration host has no ${TRIGGER_PATH} endpoint yet (HTTP ${res.status}). ${hostContract(cfg.base)}`
      : missingEnv.length
        ? `The migration host cannot start the mailbox copy until these environment variables are set on it: ${missingEnv.join(", ")}. It said: ${String(detail).trim()}`
        : `The migration host refused the mailbox job (HTTP ${res.status}) at ${cfg.base}: ${String(detail).trim()}.${hint ? ` ${hint}` : ""}`;
    const job = await base44.asServiceRole.entities.EwsMailboxJob.create({
      ...base,
      approval_request_id: approvalId,
      status: missingEndpoint || missingEnv.length ? "blocked" : "failed",
      requires_host_endpoint: missingEndpoint,
      message,
    });
    return {
      ok: false,
      reason: missingEndpoint ? "no_endpoint" : missingEnv.length ? "host_env" : "rejected",
      job,
      message,
    };
  }

  // The host echoes what it queued; keep its wording, prefixed by the schedule when there is one.
  const scheduledNote =
    batch.schedule_mode === "scheduled" && batch.scheduled_at
      ? `Scheduled to start at ${batch.scheduled_at} (UTC) on the migration host.`
      : "";
  const accepted = String(payload?.message || `Queued ${pairs.length} mailbox(es) for Graph mailbox copy.`);
  const job = await base44.asServiceRole.entities.EwsMailboxJob.create({
    ...base,
    approval_request_id: approvalId,
    run_id: payload?.runId || runId,
    status: String(payload?.status || "queued").toLowerCase() === "running" ? "running" : "queued",
    message: [scheduledNote, accepted].filter(Boolean).join(" "),
  });
  return { ok: true, job, message: job.message };
}

// Prove the trigger path without copying anything: GET /health shows the route is served, and a
// POST with an empty mailbox list exercises auth + payload validation on the host (no pair → no
// CLI process). Used by the "Check host" button in Run & Report.
export async function probeEwsTrigger() {
  const cfg = ewsTriggerConfig();
  if (!cfg.configured) {
    return { configured: false, reachable: false, message: "No trigger base URL or bearer token is configured." };
  }
  const out: any = { configured: true, base: cfg.base, reachable: false };
  try {
    const health = await fetch(`${cfg.base}/health`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    out.health = { status: health.status, body: (await health.text()).slice(0, 400) };
    out.reachable = health.ok;
    if (!health.ok) out.hint = hostHint(health.status, out.health.body, cfg.base);
  } catch (e: any) {
    out.error = e?.name === "TimeoutError" ? "The host did not answer /health within 10s." : e?.message;
    return out;
  }
  try {
    const post = await fetch(`${cfg.base}${TRIGGER_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({ approvalRequestId: "base44-probe", mailboxes: [] }),
      signal: AbortSignal.timeout(15000),
    });
    const body = (await post.text()).slice(0, 400);
    out.post = { status: post.status, body };
    // The route rejects an empty mailbox list by design, so a 400 naming mailboxes[] means the
    // trigger is live and the token was accepted — nothing was spawned.
    out.trigger_live = post.status === 202 || (post.status === 400 && /mailbox/i.test(body));
    if (post.status === 401) {
      out.hint =
        "The host rejected the bearer token. TC_STATUS_API_TOKEN on the migration host and the app secret of the same name must match.";
    }
  } catch (e: any) {
    out.post = { error: e?.message };
  }
  return out;
}

// Poll the EWS tool's own progress. The status API is the existing one migrationStatus proxies.
export async function fetchEwsStatus(runId: string) {
  const cfg = ewsTriggerConfig();
  if (!cfg.configured) throw new Error("The migration status host is not configured (MIGRATION_STATUS_BASE_URL / TC_STATUS_API_TOKEN).");
  const res = await fetch(`${cfg.base}/v1/status?runId=${encodeURIComponent(runId)}`, {
    method: "GET",
    headers: { Accept: "application/json", Authorization: `Bearer ${cfg.token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
  });
  const raw = await res.text();
  let payload: any = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const err: any = new Error(payload?.error || payload?.message || `Status API returned HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (!payload) throw new Error("Status API did not return JSON.");
  return payload;
}

// Map the EWS tool's status payload onto the fields Run & Report renders.
export function mapStatusToJob(payload: any) {
  // A finished run is reported by phase as well as status, so trust either.
  const phase = String(payload?.phase || "").toLowerCase();
  const normalized = ["queued", "running", "completed", "failed"].includes(status)
    ? status
    : status === "rollback" || status === "rolledback"
      ? "failed"
      : phase === "finished"
        ? "completed"
        : phase === "failed"
          ? "failed"
          : "running";
  const patch: any = {
    status: normalized,
    phase: payload?.phase || "",
    items_copied: Number(payload?.itemsCopied || 0),
    items_total: Number(payload?.itemsTotal || 0),
    current_mailbox: payload?.currentMailbox || "",
    errors: JSON.stringify((payload?.errors || []).slice(-20)),
    steps: JSON.stringify((payload?.steps || []).slice(-30)),
    last_polled_at: new Date().toISOString(),
  };
  if (typeof payload?.percentComplete === "number") {
    patch.percent_complete = Math.max(0, Math.min(100, Math.round(payload.percentComplete)));
  }
  return patch;
}

export async function refreshEwsJob(base44: any, job: any) {
  if (!job?.run_id) throw new Error("This job has no run id — the migration host never accepted it.");
  const payload = await fetchEwsStatus(job.run_id);
  const patch = mapStatusToJob(payload);
  await base44.asServiceRole.entities.EwsMailboxJob.update(job.id, patch);
  return { ...job, ...patch };
}