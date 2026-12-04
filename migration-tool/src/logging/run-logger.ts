import { appendFileSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isProvisionalTargetId,
  writeRunManifest,
  type IdMapRecord,
  type RunManifest,
} from "./run-manifest.js";
import { formatLocal, nowIso } from "../status/timestamps.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface RunLogEvent {
  ts: string;
  level: LogLevel;
  event: string;
  [key: string]: unknown;
}

export interface RunLoggerOptions {
  directory: string;
  runId: string;
  maxLogFilesCount?: number;
  format?: "jsonl" | "text";
}

/**
 * One structured log file per migration run.
 * Writes JSONL (default) under a configurable directory (e.g. migration-tool/logs/).
 */
export class MigrationRunLogger {
  readonly filePath: string;
  readonly manifestPath: string;
  readonly startedAt: string;
  private readonly format: "jsonl" | "text";
  private closed = false;
  private sourceMailbox?: string;
  private targetMailbox?: string;
  private approvalRequestId?: string;
  private mappings: IdMapRecord[] = [];
  private itemsCopied = 0;
  private bytesCopied = 0;
  private itemsTotalEstimate = 0;
  private currentFolder: string | null = null;
  private currentWorkload: string | null = null;
  private retries = 0;
  private errors: Array<{ ts: string; tsLocal: string; message: string; event?: string }> = [];
  private phase: "running" | "paused" | "finished" | "failed" = "running";
  readonly progressPath: string;

  constructor(private readonly opts: RunLoggerOptions) {
    mkdirSync(opts.directory, { recursive: true });
    this.startedAt = new Date().toISOString();
    const stamp = this.startedAt.replace(/[:.]/g, "-");
    const base = `migration-run-${stamp}-${opts.runId.slice(0, 8)}`;
    const ext = (opts.format || "jsonl") === "text" ? "log" : "jsonl";
    this.filePath = join(opts.directory, `${base}.${ext}`);
    this.manifestPath = join(opts.directory, `${base}.idmap.json`);
    this.progressPath = join(opts.directory, `${base}.progress.json`);
    this.format = opts.format || "jsonl";
    writeFileSync(this.filePath, "", "utf8");
    this.info("run.start", {
      runId: opts.runId,
      startedAt: this.startedAt,
      logFile: this.filePath,
      manifestPath: this.manifestPath,
      progressPath: this.progressPath,
    });
    this.flushProgress("running");
    this.pruneOldFiles();
  }

  info(event: string, data?: Record<string, unknown>): void {
    this.write("info", event, data);
  }

  warn(event: string, data?: Record<string, unknown>): void {
    this.write("warn", event, data);
  }

  error(event: string, data?: Record<string, unknown>): void {
    const ts = nowIso();
    this.errors.push({
      ts,
      tsLocal: formatLocal(ts) || ts,
      message: String(data?.error || data?.reason || data?.message || event),
      event,
    });
    this.write("error", event, data);
    this.flushProgress(this.phase === "finished" ? "failed" : this.phase);
  }

  debug(event: string, data?: Record<string, unknown>): void {
    this.write("debug", event, data);
  }

  logMailbox(mailbox: { source: string; target: string; approvalRequestId?: string }): void {
    this.sourceMailbox = mailbox.source;
    this.targetMailbox = mailbox.target;
    if (mailbox.approvalRequestId) this.approvalRequestId = mailbox.approvalRequestId;
    this.info("mailbox.processed", {
      sourceMailbox: mailbox.source,
      targetMailbox: mailbox.target,
      approvalRequestId: mailbox.approvalRequestId || null,
    });
    this.flushProgress("running");
  }

  logApproval(approvalRequestId: string, details?: Record<string, unknown>): void {
    this.approvalRequestId = approvalRequestId;
    this.info("approval.validated", {
      approvalRequestId,
      ...details,
    });
    this.flushProgress("running");
  }

  logFolderBatch(data: {
    mailboxSmtp: string;
    workload: string;
    folderId: string;
    folderName: string;
    itemsCopied: number;
    bytes: number;
    itemIds?: string[];
    folderTotalCount?: number;
  }): void {
    this.currentFolder = data.folderName;
    this.currentWorkload = data.workload;
    this.itemsCopied += data.itemsCopied;
    this.bytesCopied += data.bytes;
    if (data.folderTotalCount && data.folderTotalCount > 0) {
      this.itemsTotalEstimate += data.folderTotalCount;
    }
    this.info("folder.batch", {
      mailboxSmtp: data.mailboxSmtp,
      workload: data.workload,
      folderId: data.folderId,
      folderName: data.folderName,
      itemsCopied: data.itemsCopied,
      bytes: data.bytes,
      folderTotalCount: data.folderTotalCount ?? null,
      itemIdCount: data.itemIds?.length ?? data.itemsCopied,
      itemIdsSample: (data.itemIds || []).slice(0, 20),
    });
    this.flushProgress("running");
  }

  logIdMappings(
    entries: Array<{ sourceId: string; targetId: string; workload?: string; folderId?: string; folderName?: string }>,
    total: number,
  ): void {
    for (const row of entries) {
      const record: IdMapRecord = {
        sourceId: row.sourceId,
        targetId: row.targetId,
        deletable: !isProvisionalTargetId(row.targetId),
        workload: row.workload,
        folderId: row.folderId,
        folderName: row.folderName,
      };
      this.mappings.push(record);
      this.info("idmap.entry", { ...record });
    }
    this.info("idmap.snapshot", {
      total,
      sample: entries.slice(0, 50),
      deletableCount: this.mappings.filter((m) => m.deletable).length,
      provisionalCount: this.mappings.filter((m) => !m.deletable).length,
    });
    this.persistManifest("running");
  }

  logRetry(data: { label: string; attempt: number; waitMs: number; error?: string }): void {
    this.retries += 1;
    this.warn("retry", data);
    this.flushProgress(this.phase);
  }

  end(summary: Record<string, unknown>): void {
    if (this.closed) return;
    const endedAt = new Date().toISOString();
    const status = String(summary.status || "unknown");
    this.phase = /fail/i.test(status) ? "failed" : /paused/i.test(status) ? "paused" : "finished";
    if (summary.error) {
      this.errors.push({
        ts: endedAt,
        tsLocal: formatLocal(endedAt) || endedAt,
        message: String(summary.error),
        event: "run.end",
      });
    }
    this.info("run.end", {
      endedAt,
      startedAt: this.startedAt,
      ...summary,
    });
    this.persistManifest(status, endedAt);
    this.flushProgress(this.phase, endedAt, status);
    this.closed = true;
  }

  private flushProgress(
    phase: "running" | "paused" | "finished" | "failed",
    endedAt?: string,
    status?: string,
  ): void {
    const total = this.itemsTotalEstimate > 0 ? this.itemsTotalEstimate : this.mappings.length || null;
    const percent =
      total && total > 0 ? Math.min(100, Math.round((this.itemsCopied / total) * 1000) / 10) : phase === "finished" ? 100 : null;
    const updatedAt = nowIso();
    const body = {
      runId: this.opts.runId,
      phase,
      status: status || phase,
      startedAt: this.startedAt,
      startedAtLocal: formatLocal(this.startedAt),
      endedAt: endedAt || null,
      endedAtLocal: formatLocal(endedAt || null),
      approvalRequestId: this.approvalRequestId || null,
      currentMailbox: this.sourceMailbox || null,
      targetMailbox: this.targetMailbox || null,
      currentFolder: this.currentFolder,
      currentWorkload: this.currentWorkload,
      itemsCopied: this.itemsCopied,
      itemsTotal: total,
      percentComplete: percent,
      bytesCopied: this.bytesCopied,
      errors: this.errors.slice(-20),
      steps: [],
      retries: this.retries,
      logFile: this.filePath,
      progressFile: this.progressPath,
      updatedAt,
      updatedAtLocal: formatLocal(updatedAt),
      generatedAt: updatedAt,
      generatedAtLocal: formatLocal(updatedAt),
    };
    writeFileSync(this.progressPath, JSON.stringify(body, null, 2), "utf8");
  }

  private persistManifest(status: string, endedAt?: string): void {
    const writtenAt = nowIso();
    const manifest: RunManifest = {
      runId: this.opts.runId,
      logFile: this.filePath,
      startedAt: this.startedAt,
      startedAtLocal: formatLocal(this.startedAt),
      endedAt,
      endedAtLocal: formatLocal(endedAt || null),
      status,
      approvalRequestId: this.approvalRequestId || null,
      sourceMailbox: this.sourceMailbox,
      targetMailbox: this.targetMailbox,
      mappings: this.mappings,
      writtenAt,
      writtenAtLocal: formatLocal(writtenAt),
    };
    writeRunManifest(this.manifestPath, manifest);
  }

  private write(level: LogLevel, event: string, data?: Record<string, unknown>): void {
    if (this.closed) return;
    const ts = nowIso();
    const entry: RunLogEvent = {
      ts,
      tsLocal: formatLocal(ts) || ts,
      level,
      event,
      ...(data || {}),
    };
    if (this.format === "text") {
      const { ts, level: lvl, event: ev, ...rest } = entry;
      appendFileSync(
        this.filePath,
        `${ts} [${lvl.toUpperCase()}] ${ev} ${JSON.stringify(rest)}\n`,
        "utf8",
      );
    } else {
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf8");
    }
  }

  private pruneOldFiles(): void {
    const max = this.opts.maxLogFilesCount ?? 20;
    if (max <= 0) return;
    try {
      const files = readdirSync(this.opts.directory)
        .filter((f) => f.startsWith("migration-run-"))
        .map((f) => join(this.opts.directory, f))
        .sort();
      while (files.length > max) {
        const oldest = files.shift();
        if (oldest) unlinkSync(oldest);
      }
    } catch {
      // non-fatal
    }
  }
}
