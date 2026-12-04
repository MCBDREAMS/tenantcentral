import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { formatLocal, nowIso } from "./timestamps.js";

export interface MailboxPair {
  sourceSmtp: string;
  targetSmtp: string;
  options?: Record<string, unknown>;
}

export interface MailboxJobRequest {
  runId?: string;
  approvalRequestId?: string;
  sourceTenantId?: string;
  targetTenantId?: string;
  toolPath?: string;
  mailboxes?: MailboxPair[];
  /** When true, discover+map only (CLI --dry-discover). */
  dryDiscover?: boolean;
}

export interface MailboxJobAcceptResult {
  accepted: boolean;
  runId: string;
  status: "queued" | "rejected";
  message: string;
  mailboxCount: number;
  commands: string[];
  missingEnv?: string[];
  toolPath: string;
  transport: "graph-mailbox-copy";
}

const REQUIRED_ENV = [
  "TC_SOURCE_TENANT_ID",
  "TC_MIGRATION_CLIENT_ID",
  "TC_MIGRATION_CLIENT_SECRET",
  "TC_TARGET_TENANT_ID",
  "TC_TARGET_CLIENT_ID",
  "TC_TARGET_CLIENT_SECRET",
] as const;

function missingRequiredEnv(): string[] {
  return REQUIRED_ENV.filter((name) => !process.env[name]?.trim());
}

function defaultToolPath(override?: string): string {
  const fromEnv = process.env.TC_MIGRATE_TOOL_PATH?.trim();
  const candidate = override?.trim() || fromEnv || resolve(process.cwd());
  return resolve(candidate);
}

function writeJobMarker(logDirectory: string, payload: Record<string, unknown>): void {
  mkdirSync(logDirectory, { recursive: true });
  const runId = String(payload.runId || "unknown");
  const path = join(logDirectory, `mailbox-job-${runId}.json`);
  writeFileSync(path, JSON.stringify(payload, null, 2), "utf8");
}

/**
 * Validate and enqueue internal Graph mailbox-copy jobs for Base44.
 * Spawns `npm run dev -- mailbox-copy <src> <tgt> --approval <id>` per pair.
 * Does not block the HTTP response on completion.
 */
export function enqueueMailboxJobs(
  body: MailboxJobRequest,
  logDirectory: string,
): MailboxJobAcceptResult {
  const runId = String(body.runId || "").trim() || `mbx-${Date.now().toString(36)}`;
  const approvalRequestId = String(body.approvalRequestId || "").trim();
  const mailboxes = Array.isArray(body.mailboxes) ? body.mailboxes : [];
  const toolPath = defaultToolPath(body.toolPath);
  const dryDiscover = Boolean(body.dryDiscover);

  if (!approvalRequestId) {
    return {
      accepted: false,
      runId,
      status: "rejected",
      message: "approvalRequestId is required",
      mailboxCount: 0,
      commands: [],
      toolPath,
      transport: "graph-mailbox-copy",
    };
  }

  if (mailboxes.length === 0) {
    return {
      accepted: false,
      runId,
      status: "rejected",
      message: "mailboxes[] is required (each item needs sourceSmtp and targetSmtp)",
      mailboxCount: 0,
      commands: [],
      toolPath,
      transport: "graph-mailbox-copy",
    };
  }

  for (const mb of mailboxes) {
    if (!String(mb?.sourceSmtp || "").trim() || !String(mb?.targetSmtp || "").trim()) {
      return {
        accepted: false,
        runId,
        status: "rejected",
        message: "Each mailbox requires sourceSmtp and targetSmtp",
        mailboxCount: mailboxes.length,
        commands: [],
        toolPath,
        transport: "graph-mailbox-copy",
      };
    }
  }

  if (!existsSync(join(toolPath, "package.json"))) {
    return {
      accepted: false,
      runId,
      status: "rejected",
      message: `toolPath does not look like migration-tool (missing package.json): ${toolPath}`,
      mailboxCount: mailboxes.length,
      commands: [],
      toolPath,
      transport: "graph-mailbox-copy",
    };
  }

  const missingEnv = missingRequiredEnv();
  const commands = mailboxes.map((mb) => {
    const base = `npm run dev -- mailbox-copy ${String(mb.sourceSmtp).trim()} ${String(mb.targetSmtp).trim()} --approval ${approvalRequestId}`;
    return dryDiscover ? `${base} --dry-discover` : base;
  });

  const startedAt = nowIso();
  writeJobMarker(logDirectory, {
    runId,
    approvalRequestId,
    sourceTenantId: body.sourceTenantId || null,
    targetTenantId: body.targetTenantId || null,
    toolPath,
    mailboxes,
    commands,
    missingEnv,
    accepted: missingEnv.length === 0,
    status: missingEnv.length ? "blocked_missing_env" : "queued",
    transport: "graph-mailbox-copy",
    startedAt,
    startedAtLocal: formatLocal(startedAt),
  });

  if (missingEnv.length) {
    return {
      accepted: false,
      runId,
      status: "rejected",
      message: `Cannot spawn mailbox-copy until these env vars are set on the host: ${missingEnv.join(", ")}`,
      mailboxCount: mailboxes.length,
      commands,
      missingEnv,
      toolPath,
      transport: "graph-mailbox-copy",
    };
  }

  setImmediate(() => {
    void runMailboxQueue({
      runId,
      approvalRequestId,
      mailboxes,
      toolPath,
      logDirectory,
      sourceTenantId: body.sourceTenantId,
      targetTenantId: body.targetTenantId,
      dryDiscover,
    });
  });

  return {
    accepted: true,
    runId,
    status: "queued",
    message: `Queued ${mailboxes.length} mailbox-copy job(s) on Graph transport; progress via GET /v1/status?runId=${encodeURIComponent(runId)}`,
    mailboxCount: mailboxes.length,
    commands,
    toolPath,
    transport: "graph-mailbox-copy",
  };
}

async function runMailboxQueue(opts: {
  runId: string;
  approvalRequestId: string;
  mailboxes: MailboxPair[];
  toolPath: string;
  logDirectory: string;
  sourceTenantId?: string;
  targetTenantId?: string;
  dryDiscover?: boolean;
}): Promise<void> {
  const results: Array<Record<string, unknown>> = [];
  for (const mb of opts.mailboxes) {
    const sourceSmtp = String(mb.sourceSmtp).trim();
    const targetSmtp = String(mb.targetSmtp).trim();
    const startedAt = nowIso();
    const result = await spawnMailboxCopy({
      cwd: opts.toolPath,
      sourceSmtp,
      targetSmtp,
      approvalRequestId: opts.approvalRequestId,
      dryDiscover: opts.dryDiscover,
      envExtras: {
        ...(opts.sourceTenantId ? { TC_SOURCE_TENANT_ID: String(opts.sourceTenantId) } : {}),
        ...(opts.targetTenantId ? { TC_TARGET_TENANT_ID: String(opts.targetTenantId) } : {}),
      },
    });
    results.push({
      sourceSmtp,
      targetSmtp,
      startedAt,
      startedAtLocal: formatLocal(startedAt),
      endedAt: nowIso(),
      transport: "graph-mailbox-copy",
      ...result,
    });
  }

  const endedAt = nowIso();
  writeJobMarker(opts.logDirectory, {
    runId: opts.runId,
    approvalRequestId: opts.approvalRequestId,
    status: results.every((r) => r.exitCode === 0) ? "finished" : "failed",
    transport: "graph-mailbox-copy",
    endedAt,
    endedAtLocal: formatLocal(endedAt),
    results,
  });
}

function spawnMailboxCopy(opts: {
  cwd: string;
  sourceSmtp: string;
  targetSmtp: string;
  approvalRequestId: string;
  dryDiscover?: boolean;
  envExtras: Record<string, string>;
}): Promise<{ exitCode: number | null; signal: string | null; stdoutTail: string; stderrTail: string }> {
  return new Promise((resolvePromise) => {
    const args = [
      "run",
      "dev",
      "--",
      "mailbox-copy",
      opts.sourceSmtp,
      opts.targetSmtp,
      "--approval",
      opts.approvalRequestId,
    ];
    if (opts.dryDiscover) args.push("--dry-discover");

    const child = spawn("npm", args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.envExtras },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 8000) stdout = stdout.slice(-8000);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (err) => {
      resolvePromise({
        exitCode: null,
        signal: null,
        stdoutTail: stdout,
        stderrTail: `${stderr}\n${err.message}`.trim(),
      });
    });
    child.on("close", (code, signal) => {
      resolvePromise({
        exitCode: code,
        signal,
        stdoutTail: stdout.trim(),
        stderrTail: stderr.trim(),
      });
    });
  });
}

export function readJsonBody(req: { on: Function }, limitBytes = 1_000_000): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
