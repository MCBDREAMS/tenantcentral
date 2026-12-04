import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { RunLogEvent } from "./run-logger.js";

export interface IdMapRecord {
  sourceId: string;
  targetId: string;
  /** True when targetId is a real target item id (not pending:...). */
  deletable: boolean;
  workload?: string;
  folderId?: string;
  folderName?: string;
}

export interface RunManifest {
  runId: string;
  logFile: string;
  startedAt?: string;
  startedAtLocal?: string | null;
  endedAt?: string;
  endedAtLocal?: string | null;
  status?: string;
  approvalRequestId?: string | null;
  sourceMailbox?: string;
  targetMailbox?: string;
  mappings: IdMapRecord[];
  /** When this manifest file was last written. */
  writtenAt?: string;
  writtenAtLocal?: string | null;
}

export function isProvisionalTargetId(targetId: string): boolean {
  return targetId.startsWith("pending:");
}

export function writeRunManifest(path: string, manifest: RunManifest): void {
  writeFileSync(path, JSON.stringify(manifest, null, 2), "utf8");
}

export function loadRunManifest(path: string): RunManifest {
  return JSON.parse(readFileSync(path, "utf8")) as RunManifest;
}

/** Find a run by full UUID or 8-char prefix; prefer companion .idmap.json, else rebuild from .jsonl. */
export function findRunManifest(logDirectory: string, runIdOrPrefix: string): RunManifest {
  const needle = runIdOrPrefix.trim().toLowerCase();
  if (!needle) throw new Error("run id is required");

  const files = existsSync(logDirectory) ? readdirSync(logDirectory) : [];
  const idmapFiles = files.filter((f) => f.endsWith(".idmap.json"));
  for (const f of idmapFiles) {
    const full = join(logDirectory, f);
    try {
      const m = loadRunManifest(full);
      if (m.runId.toLowerCase() === needle || m.runId.toLowerCase().startsWith(needle)) {
        return { ...m, logFile: m.logFile || full.replace(/\.idmap\.json$/, ".jsonl") };
      }
    } catch {
      // continue
    }
  }

  const jsonl = files
    .filter((f) => f.startsWith("migration-run-") && (f.endsWith(".jsonl") || f.endsWith(".log")))
    .map((f) => join(logDirectory, f));

  for (const file of jsonl) {
    const rebuilt = rebuildManifestFromLog(file);
    if (!rebuilt) continue;
    if (
      rebuilt.runId.toLowerCase() === needle ||
      rebuilt.runId.toLowerCase().startsWith(needle) ||
      file.toLowerCase().includes(needle)
    ) {
      return rebuilt;
    }
  }

  throw new Error(`No migration run log/manifest found for id "${runIdOrPrefix}" in ${logDirectory}`);
}

export function rebuildManifestFromLog(logFile: string): RunManifest | null {
  const text = readFileSync(logFile, "utf8");
  const events: RunLogEvent[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("{")) {
      try {
        events.push(JSON.parse(trimmed) as RunLogEvent);
      } catch {
        // text format lines are skipped for rebuild
      }
    }
  }
  if (events.length === 0) return null;

  const start = events.find((e) => e.event === "run.start");
  const end = [...events].reverse().find((e) => e.event === "run.end");
  const mailbox = events.find((e) => e.event === "mailbox.processed");
  const approval = events.find((e) => e.event === "approval.validated");
  const snapshot = [...events].reverse().find((e) => e.event === "idmap.snapshot");

  const runId = String(start?.runId || "");
  if (!runId) return null;

  const mappings: IdMapRecord[] = [];
  const sample = (snapshot?.sample as Array<{ sourceId: string; targetId: string }> | undefined) || [];
  for (const row of sample) {
    if (!row?.sourceId || !row?.targetId) continue;
    mappings.push({
      sourceId: row.sourceId,
      targetId: row.targetId,
      deletable: !isProvisionalTargetId(row.targetId),
    });
  }

  // Prefer per-entry events if present
  for (const e of events.filter((x) => x.event === "idmap.entry")) {
    const sourceId = String(e.sourceId || "");
    const targetId = String(e.targetId || "");
    if (!sourceId || !targetId) continue;
    mappings.push({
      sourceId,
      targetId,
      deletable: !isProvisionalTargetId(targetId),
      workload: e.workload ? String(e.workload) : undefined,
      folderId: e.folderId ? String(e.folderId) : undefined,
      folderName: e.folderName ? String(e.folderName) : undefined,
    });
  }

  // Dedupe by sourceId (last wins)
  const bySource = new Map<string, IdMapRecord>();
  for (const m of mappings) bySource.set(m.sourceId, m);

  return {
    runId,
    logFile,
    startedAt: start?.startedAt ? String(start.startedAt) : start?.ts,
    endedAt: end?.endedAt ? String(end.endedAt) : end?.ts,
    status: end?.status ? String(end.status) : undefined,
    approvalRequestId:
      (approval?.approvalRequestId as string | undefined) ||
      (mailbox?.approvalRequestId as string | undefined) ||
      null,
    sourceMailbox: mailbox?.sourceMailbox ? String(mailbox.sourceMailbox) : undefined,
    targetMailbox: mailbox?.targetMailbox ? String(mailbox.targetMailbox) : undefined,
    mappings: [...bySource.values()],
  };
}
