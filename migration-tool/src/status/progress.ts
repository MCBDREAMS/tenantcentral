import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RunLogEvent } from "../logging/run-logger.js";
import { findRunManifest, loadRunManifest, rebuildManifestFromLog } from "../logging/run-manifest.js";
import { formatLocal, nowIso, stampNow, timed } from "./timestamps.js";

export type JobPhase = "running" | "paused" | "finished" | "failed" | "unknown";

export interface ProgressStep {
  /** Stable step name for the UI (e.g. run.start, approval, folder.batch). */
  name: string;
  event: string;
  /** started | updated | completed | failed */
  outcome: "started" | "updated" | "completed" | "failed" | "info";
  at: string;
  atLocal: string;
  detail?: string | null;
}

export interface JobProgress {
  runId: string;
  phase: JobPhase;
  status: string;
  startedAt: string | null;
  startedAtLocal: string | null;
  endedAt: string | null;
  endedAtLocal: string | null;
  approvalRequestId: string | null;
  currentMailbox: string | null;
  targetMailbox: string | null;
  currentFolder: string | null;
  currentWorkload: string | null;
  itemsCopied: number;
  itemsTotal: number | null;
  percentComplete: number | null;
  bytesCopied: number;
  errors: Array<{ ts: string; tsLocal: string; message: string; event?: string }>;
  /** Chronological phase/step timeline derived from the run log. */
  steps: ProgressStep[];
  retries: number;
  logFile: string | null;
  progressFile: string | null;
  updatedAt: string;
  updatedAtLocal: string;
  /** When this status payload was produced. */
  generatedAt: string;
  generatedAtLocal: string;
}

/** Thrown when a caller asked for a specific runId that is not in the log directory. */
export class RunNotFoundError extends Error {
  readonly runId: string;

  constructor(runId: string, detail?: string) {
    super(detail || `No migration run found for id "${runId}"`);
    this.name = "RunNotFoundError";
    this.runId = runId;
  }
}

function runIdMatches(actual: string, requested: string): boolean {
  const a = actual.trim().toLowerCase();
  const r = requested.trim().toLowerCase();
  if (!a || !r) return false;
  return a === r || a.startsWith(r) || r.startsWith(a);
}

function parseEvents(logFile: string): RunLogEvent[] {
  if (!existsSync(logFile)) return [];
  const text = readFileSync(logFile, "utf8");
  const events: RunLogEvent[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      events.push(JSON.parse(t) as RunLogEvent);
    } catch {
      // skip
    }
  }
  return events;
}

function phaseFromStatus(status: string | undefined, hasEnd: boolean): JobPhase {
  const s = (status || "").toLowerCase();
  if (s.includes("paused")) return "paused";
  if (s.includes("fail")) return "failed";
  if (s.includes("rolled_back") || s.includes("completed") || s.includes("finished")) return "finished";
  if (hasEnd) return s.includes("fail") ? "failed" : "finished";
  if (s === "running" || s === "pending" || s === "awaiting_approval") return "running";
  return hasEnd ? "finished" : "running";
}

function stepOutcome(event: string, level?: string): ProgressStep["outcome"] {
  const e = event.toLowerCase();
  if (level === "error" || e.includes("fail")) return "failed";
  if (e.endsWith(".start") || e.includes(".start")) return "started";
  if (e.endsWith(".end") || e.includes("completed") || e.includes("validated")) return "completed";
  if (e.includes("batch") || e.includes("retry") || e.includes("snapshot")) return "updated";
  return "info";
}

function buildSteps(events: RunLogEvent[]): ProgressStep[] {
  const interesting = new Set([
    "run.start",
    "run.end",
    "run.failed",
    "approval.validated",
    "mailbox.processed",
    "folder.batch",
    "idmap.snapshot",
    "retry",
  ]);
  const steps: ProgressStep[] = [];
  for (const e of events) {
    if (!interesting.has(e.event) && e.level !== "error") continue;
    const at = String(e.ts || e.startedAt || e.endedAt || nowIso());
    const detailParts: string[] = [];
    if (e.folderName) detailParts.push(`folder=${e.folderName}`);
    if (e.workload) detailParts.push(`workload=${e.workload}`);
    if (e.sourceMailbox) detailParts.push(`source=${e.sourceMailbox}`);
    if (e.targetMailbox) detailParts.push(`target=${e.targetMailbox}`);
    if (e.status) detailParts.push(`status=${e.status}`);
    if (e.error) detailParts.push(String(e.error));
    if (e.message && !e.error) detailParts.push(String(e.message));
    steps.push({
      name: e.event,
      event: e.event,
      outcome: stepOutcome(e.event, e.level),
      at,
      atLocal: formatLocal(at) || at,
      detail: detailParts.length ? detailParts.join("; ") : null,
    });
  }
  return steps;
}

/** Ensure every progress payload carries generatedAt + local stamps. */
export function withGeneratedAt(progress: JobProgress): JobProgress {
  const gen = stampNow();
  const started = progress.startedAt ? timed(progress.startedAt) : null;
  const ended = progress.endedAt ? timed(progress.endedAt) : null;
  const updated = timed(progress.updatedAt || gen.at);
  return {
    ...progress,
    startedAt: started?.at ?? progress.startedAt,
    startedAtLocal: started?.atLocal ?? progress.startedAtLocal ?? null,
    endedAt: ended?.at ?? progress.endedAt,
    endedAtLocal: ended?.atLocal ?? progress.endedAtLocal ?? null,
    updatedAt: updated.at,
    updatedAtLocal: updated.atLocal,
    generatedAt: gen.at,
    generatedAtLocal: gen.atLocal,
    errors: (progress.errors || []).map((err) => ({
      ...err,
      ts: err.ts || gen.at,
      tsLocal: err.tsLocal || formatLocal(err.ts) || gen.atLocal,
    })),
    steps: (progress.steps || []).map((s) => ({
      ...s,
      atLocal: s.atLocal || formatLocal(s.at) || s.at,
    })),
  };
}

/**
 * Build pollable progress JSON from a run's log + optional .progress.json sidecar.
 * When `runIdOrPrefix` is set, only that run is returned; missing runs throw RunNotFoundError
 * (never silently fall back to the latest run).
 */
export function buildJobProgress(logDirectory: string, runIdOrPrefix?: string): JobProgress {
  let logFile: string | null = null;
  let progressFile: string | null = null;
  const requested = runIdOrPrefix?.trim() || "";
  let runId = requested;

  if (requested) {
    try {
      const manifest = findRunManifest(logDirectory, requested);
      runId = manifest.runId;
      logFile = manifest.logFile;
      if (!logFile || !existsSync(logFile)) {
        throw new RunNotFoundError(requested, `Run "${requested}" found in manifest but log file is missing`);
      }
      if (!runIdMatches(runId, requested)) {
        throw new RunNotFoundError(requested);
      }
      const base = logFile.replace(/\.(jsonl|log)$/i, "");
      const candidate = `${base}.progress.json`;
      if (existsSync(candidate)) progressFile = candidate;
    } catch (err) {
      if (err instanceof RunNotFoundError) throw err;
      throw new RunNotFoundError(
        requested,
        err instanceof Error ? err.message : `No migration run found for id "${requested}"`,
      );
    }
  } else {
    const latest = findLatestRunFiles(logDirectory);
    if (!latest) {
      return withGeneratedAt(emptyProgress("no-runs", "No migration runs found in log directory"));
    }
    logFile = latest.logFile;
    progressFile = latest.progressFile;
    runId = latest.runId;
  }

  // Prefer live sidecar when present (updated during the run).
  if (progressFile && existsSync(progressFile)) {
    try {
      const live = JSON.parse(readFileSync(progressFile, "utf8")) as Partial<JobProgress>;
      if (live.runId && (!requested || runIdMatches(String(live.runId), requested))) {
        // Rebuild steps from log so timeline stays complete even if sidecar is sparse.
        const fromLog = progressFromLog(logFile!, String(live.runId), progressFile);
        return withGeneratedAt({
          ...fromLog,
          ...live,
          runId: String(live.runId),
          steps: fromLog.steps,
          logFile,
          progressFile,
          updatedAt: nowIso(),
        } as JobProgress);
      }
    } catch {
      // fall back to log parse
    }
  }

  const progress = progressFromLog(logFile!, runId, progressFile);
  if (requested && !runIdMatches(progress.runId, requested)) {
    throw new RunNotFoundError(requested);
  }
  return withGeneratedAt(progress);
}

export function listJobProgress(logDirectory: string, limit = 20): JobProgress[] {
  const files = existsSync(logDirectory)
    ? readdirSync(logDirectory).filter((f) => f.startsWith("migration-run-") && f.endsWith(".jsonl"))
    : [];
  const ranked = files
    .map((f) => {
      const full = join(logDirectory, f);
      return { full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit);

  return ranked.map(({ full }) => {
    const rebuilt = rebuildManifestFromLog(full);
    return withGeneratedAt(
      progressFromLog(full, rebuilt?.runId || "unknown", full.replace(/\.jsonl$/i, ".progress.json")),
    );
  });
}

function progressFromLog(logFile: string, runId: string, progressFile: string | null): JobProgress {
  const events = parseEvents(logFile);
  const start = events.find((e) => e.event === "run.start");
  const end = [...events].reverse().find((e) => e.event === "run.end");
  const mailbox = [...events].reverse().find((e) => e.event === "mailbox.processed");
  const approval = [...events].reverse().find((e) => e.event === "approval.validated");
  const folderBatches = events.filter((e) => e.event === "folder.batch");
  const lastFolder = folderBatches.length ? folderBatches[folderBatches.length - 1] : undefined;
  const errors = events
    .filter((e) => e.level === "error" || e.event === "run.failed")
    .map((e) => {
      const ts = String(e.ts || nowIso());
      return {
        ts,
        tsLocal: formatLocal(ts) || ts,
        message: String(e.error || e.reason || e.message || e.event),
        event: e.event,
      };
    });
  const retries = events.filter((e) => e.event === "retry").length;

  let itemsCopied = 0;
  let bytesCopied = 0;
  let itemsTotal: number | null = null;
  for (const b of folderBatches) {
    itemsCopied += Number(b.itemsCopied || 0);
    bytesCopied += Number(b.bytes || 0);
    const folderTotal = Number(b.folderTotalCount || 0);
    if (folderTotal > 0) {
      itemsTotal = (itemsTotal || 0) + folderTotal;
    }
  }

  // Manifest mappings as alternate total once pull finishes mapping
  try {
    const idmapPath = logFile.replace(/\.(jsonl|log)$/i, ".idmap.json");
    if (existsSync(idmapPath)) {
      const m = loadRunManifest(idmapPath);
      if (!itemsTotal && m.mappings.length) itemsTotal = m.mappings.length;
      if (!itemsCopied && m.mappings.length) itemsCopied = m.mappings.length;
    }
  } catch {
    // ignore
  }

  const status = String(end?.status || (start ? "running" : "unknown"));
  const phase = phaseFromStatus(status, Boolean(end));
  const percentComplete =
    itemsTotal && itemsTotal > 0
      ? Math.min(100, Math.round((itemsCopied / itemsTotal) * 1000) / 10)
      : phase === "finished"
        ? 100
        : null;

  const startedAt = start?.startedAt ? String(start.startedAt) : start?.ts ? String(start.ts) : null;
  const endedAt = end?.endedAt ? String(end.endedAt) : end?.ts ? String(end.ts) : null;
  const updatedAt = nowIso();
  const gen = stampNow();

  return {
    runId: String(start?.runId || runId),
    phase,
    status,
    startedAt,
    startedAtLocal: formatLocal(startedAt),
    endedAt,
    endedAtLocal: formatLocal(endedAt),
    approvalRequestId:
      (approval?.approvalRequestId as string | undefined) ||
      (mailbox?.approvalRequestId as string | undefined) ||
      null,
    currentMailbox: mailbox?.sourceMailbox ? String(mailbox.sourceMailbox) : null,
    targetMailbox: mailbox?.targetMailbox ? String(mailbox.targetMailbox) : null,
    currentFolder: lastFolder?.folderName ? String(lastFolder.folderName) : null,
    currentWorkload: lastFolder?.workload ? String(lastFolder.workload) : null,
    itemsCopied,
    itemsTotal,
    percentComplete,
    bytesCopied,
    errors,
    steps: buildSteps(events),
    retries,
    logFile,
    progressFile: progressFile && existsSync(progressFile) ? progressFile : null,
    updatedAt,
    updatedAtLocal: formatLocal(updatedAt) || updatedAt,
    generatedAt: gen.at,
    generatedAtLocal: gen.atLocal,
  };
}

function findLatestRunFiles(logDirectory: string): { logFile: string; progressFile: string | null; runId: string } | null {
  if (!existsSync(logDirectory)) return null;
  const files = readdirSync(logDirectory)
    .filter((f) => f.startsWith("migration-run-") && f.endsWith(".jsonl"))
    .map((f) => join(logDirectory, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const logFile = files[0];
  if (!logFile) return null;
  const rebuilt = rebuildManifestFromLog(logFile);
  const progressFile = logFile.replace(/\.jsonl$/i, ".progress.json");
  return {
    logFile,
    progressFile: existsSync(progressFile) ? progressFile : null,
    runId: rebuilt?.runId || "unknown",
  };
}

function emptyProgress(runId: string, message: string): JobProgress {
  const gen = stampNow();
  return {
    runId,
    phase: "unknown",
    status: "none",
    startedAt: null,
    startedAtLocal: null,
    endedAt: null,
    endedAtLocal: null,
    approvalRequestId: null,
    currentMailbox: null,
    targetMailbox: null,
    currentFolder: null,
    currentWorkload: null,
    itemsCopied: 0,
    itemsTotal: null,
    percentComplete: null,
    bytesCopied: 0,
    errors: [{ ts: gen.at, tsLocal: gen.atLocal, message }],
    steps: [
      {
        name: "status.empty",
        event: "status.empty",
        outcome: "info",
        at: gen.at,
        atLocal: gen.atLocal,
        detail: message,
      },
    ],
    retries: 0,
    logFile: null,
    progressFile: null,
    updatedAt: gen.at,
    updatedAtLocal: gen.atLocal,
    generatedAt: gen.at,
    generatedAtLocal: gen.atLocal,
  };
}
