import { resolve } from "node:path";
import type { ToolConfig, ResolvedAzureApp } from "../config/types.js";
import { ExchangeClient } from "../exchange-client/index.js";
import type { MailboxWorkload } from "../mailbox-copy/index.js";
import type { ApprovalChecker, ApprovalValidationResult } from "../approval/types.js";
import { ApprovalGateError } from "../approval/types.js";
import { MigrationRunLogger } from "../logging/run-logger.js";
import { sleep } from "../common/index.js";

export type JobStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "awaiting_approval";

export interface MigrationJob {
  id: string;
  sourceMailbox: string;
  targetMailbox: string;
  status: JobStatus;
  approvalRequestId?: string;
  approval?: ApprovalValidationResult;
  itemsMigrated: number;
  bytesMigrated: number;
  idMappings: number;
  workloads: MailboxWorkload[];
  lastError?: string;
  logFile?: string;
  manifestPath?: string;
  pullSummary?: Array<{
    workload: MailboxWorkload;
    foldersProcessed: number;
    itemsSeen: number;
    itemsMapped: number;
    itemsWritten?: number;
    bytesSeen: number;
    batches: number;
    skippedReason?: string;
  }>;
}

export interface CreateJobInput {
  sourceMailbox: string;
  targetMailbox: string;
  approvalRequestId?: string;
  workloads?: MailboxWorkload[];
}

/**
 * Migration engine — copies mailbox data via the internal Graph mailbox-copy path
 * (Graph-only). Jobs are gated on a valid Tenant Central ApprovalRequest id.
 * Each run writes a detailed log file under the configured logging directory.
 */
export class MigrationEngine {
  private jobs = new Map<string, MigrationJob>();

  constructor(
    private readonly cfg: ToolConfig,
    private readonly exchange: ExchangeClient,
    private readonly approvals: ApprovalChecker,
  ) {}

  get settings() {
    return this.cfg.engine;
  }

  createJob(input: CreateJobInput): MigrationJob {
    const approvalRequestId = input.approvalRequestId?.trim();
    if (this.cfg.engine.requireApprovalRequestId && !approvalRequestId) {
      throw new ApprovalGateError(
        "approvalRequestId is required before creating a mailbox copy job (Tenant Central dual-control).",
        { ok: false, requestId: "", reason: "missing approvalRequestId" },
      );
    }

    const job: MigrationJob = {
      id: crypto.randomUUID(),
      sourceMailbox: input.sourceMailbox,
      targetMailbox: input.targetMailbox,
      status: approvalRequestId ? "pending" : "awaiting_approval",
      approvalRequestId,
      itemsMigrated: 0,
      bytesMigrated: 0,
      idMappings: 0,
      workloads: (input.workloads ?? [...this.cfg.mailboxCopy.workloads]) as MailboxWorkload[],
    };
    this.jobs.set(job.id, job);
    return job;
  }

  getJob(id: string): MigrationJob | undefined {
    return this.jobs.get(id);
  }

  listJobs(): MigrationJob[] {
    return [...this.jobs.values()];
  }

  async markApproved(jobId: string, approvalRequestId: string): Promise<MigrationJob> {
    const job = this.requireJob(jobId);
    const validated = await this.assertValidApproval(approvalRequestId);
    job.approvalRequestId = validated.requestId;
    job.approval = validated;
    job.status = "pending";
    job.lastError = undefined;
    return job;
  }

  /**
   * Copy mailbox content via the internal Graph mailbox-copy path.
   * Halts before any copy work if the approval request id is missing or invalid.
   */
  async runMailboxCopy(
    jobId: string,
    sourceApp: ResolvedAzureApp,
    opts?: {
      maxBatchesPerWorkload?: number;
      targetApp?: ResolvedAzureApp;
      /** When false, discover+map only (no target writes). Default true. */
      writeToTarget?: boolean;
    },
  ): Promise<MigrationJob> {
    const job = this.requireJob(jobId);
    const log = this.openRunLog(job);
    job.logFile = log.filePath;
    job.manifestPath = log.manifestPath;
    const targetApp = opts?.targetApp ?? sourceApp;
    const writeToTarget = opts?.writeToTarget !== false;

    try {
      await this.enforceApprovalGate(job);
      log.logApproval(job.approvalRequestId || "", {
        status: job.approval?.status,
        actionType: job.approval?.actionType,
        azureTenantId: job.approval?.azureTenantId,
      });
    } catch (err) {
      job.status = "failed";
      job.lastError = err instanceof Error ? err.message : String(err);
      if (err instanceof ApprovalGateError) {
        job.approval = err.result;
        job.status = "awaiting_approval";
        log.error("approval.rejected", {
          approvalRequestId: job.approvalRequestId || null,
          reason: job.lastError,
          result: err.result,
        });
      } else {
        log.error("approval.error", { error: job.lastError });
      }
      log.end({ status: job.status, error: job.lastError });
      throw err;
    }

    job.status = "running";
    log.logMailbox({
      source: job.sourceMailbox,
      target: job.targetMailbox,
      approvalRequestId: job.approvalRequestId,
    });
    log.info("run.credentials", {
      sourceRegion: sourceApp.region,
      sourceTenantId: sourceApp.tenantId,
      sourceClientId: sourceApp.clientId,
      targetRegion: targetApp.region,
      targetTenantId: targetApp.tenantId,
      targetClientId: targetApp.clientId,
      transport: "graph-mailbox-copy",
      // never log clientSecret
    });

    this.exchange.mailboxCopy.setHooks({
      onRetry: ({ label, attempt, waitMs, error }) => {
        log.logRetry({
          label,
          attempt,
          waitMs,
          error: error instanceof Error ? error.message : String(error),
        });
      },
      onBatch: (batch) => {
        log.logFolderBatch({
          mailboxSmtp: batch.mailboxSmtp,
          workload: batch.workload,
          folderId: batch.folder.id,
          folderName: batch.folder.displayName,
          itemsCopied: batch.items.length,
          bytes: batch.bytes,
          itemIds: batch.items.map((i) => i.id),
          folderTotalCount: batch.folder.totalCount,
        });
      },
    });

    try {
      const sourceToken = await this.exchange.graphToken(sourceApp);
      log.info("auth.token_acquired", { scope: "graph", region: "source", expiresOn: sourceToken.expiresOn });
      const targetToken =
        targetApp.tenantId === sourceApp.tenantId && targetApp.clientId === sourceApp.clientId
          ? sourceToken
          : await this.exchange.graphToken(targetApp);
      if (targetToken !== sourceToken) {
        log.info("auth.token_acquired", {
          scope: "graph",
          region: "target",
          expiresOn: targetToken.expiresOn,
        });
      }

      const probe = await this.exchange.mailboxCopy.probeConnectivity(
        job.sourceMailbox,
        sourceToken.accessToken,
      );
      log.info("mailbox_copy.probe", { ok: probe.ok, detail: probe.detail, transport: "graph" });
      if (!probe.ok) {
        throw new Error(`Graph mailbox probe failed for ${job.sourceMailbox}: ${probe.detail}`);
      }

      const pulls = await this.exchange.mailboxCopy.copyAllWorkloads({
        sourceMailbox: job.sourceMailbox,
        targetMailbox: job.targetMailbox,
        sourceToken: sourceToken.accessToken,
        targetToken: targetToken.accessToken,
        maxBatchesPerWorkload: opts?.maxBatchesPerWorkload ?? this.batchesPerWorkloadCap(),
        workloads: job.workloads,
        writeToTarget,
      });

      job.pullSummary = pulls.map((p) => ({
        workload: p.workload,
        foldersProcessed: p.foldersProcessed,
        itemsSeen: p.itemsSeen,
        itemsMapped: p.itemsMapped,
        itemsWritten: p.itemsWritten,
        bytesSeen: p.bytesSeen,
        batches: p.batches.length,
        skippedReason: p.skippedReason,
      }));
      job.itemsMigrated = pulls.reduce((n, p) => n + p.itemsSeen, 0);
      job.bytesMigrated = pulls.reduce((n, p) => n + p.bytesSeen, 0);
      job.idMappings = this.exchange.mailboxCopy.idMap.size();

      for (const p of pulls) {
        log.info("workload.summary", {
          mailboxSmtp: p.mailboxSmtp,
          targetMailboxSmtp: p.targetMailboxSmtp,
          workload: p.workload,
          foldersProcessed: p.foldersProcessed,
          itemsSeen: p.itemsSeen,
          itemsMapped: p.itemsMapped,
          itemsWritten: p.itemsWritten,
          bytesSeen: p.bytesSeen,
          batches: p.batches.length,
          skippedReason: p.skippedReason || null,
          transport: "graph",
        });
      }

      log.logIdMappings(
        this.exchange.mailboxCopy.idMap.entries(),
        this.exchange.mailboxCopy.idMap.size(),
      );

      if (this.cfg.engine.minimalReportingIntervalSeconds > 0) {
        await sleep(Math.min(this.cfg.engine.minimalReportingIntervalSeconds, 2) * 1000);
      }

      job.status = "completed";
      log.end({
        status: job.status,
        approvalRequestId: job.approvalRequestId,
        sourceMailbox: job.sourceMailbox,
        targetMailbox: job.targetMailbox,
        itemsMigrated: job.itemsMigrated,
        bytesMigrated: job.bytesMigrated,
        idMappings: job.idMappings,
        pullSummary: job.pullSummary,
        transport: "graph-mailbox-copy",
      });
      return job;
    } catch (err) {
      job.status = "failed";
      job.lastError = err instanceof Error ? err.message : String(err);
      log.error("run.failed", { error: job.lastError, transport: "graph-mailbox-copy" });
      if (this.cfg.engine.dumpFailedItems) {
        log.warn("dump.failed_items", {
          enabled: true,
          dumpLocation: this.cfg.engine.dumpLocation || null,
        });
        console.warn(
          `[engine] dumpFailedItems enabled; dumpLocation=${this.cfg.engine.dumpLocation || "(unset)"}`,
        );
      }
      log.end({
        status: job.status,
        approvalRequestId: job.approvalRequestId,
        error: job.lastError,
        itemsMigrated: job.itemsMigrated,
        bytesMigrated: job.bytesMigrated,
        idMappings: job.idMappings,
        transport: "graph-mailbox-copy",
      });
      return job;
    } finally {
      this.exchange.mailboxCopy.setHooks({});
    }
  }

  /** Dry-run: limited batches, still on internal Graph copy path. */
  async runDryRun(
    jobId: string,
    sourceApp: ResolvedAzureApp,
    opts?: { targetApp?: ResolvedAzureApp },
  ): Promise<MigrationJob> {
    return this.runMailboxCopy(jobId, sourceApp, {
      maxBatchesPerWorkload: 1,
      targetApp: opts?.targetApp,
      writeToTarget: false,
    });
  }

  describeArchitecture(): Record<string, unknown> {
    return {
      mailboxTransport: "graph-mailbox-copy",
      mailboxCopy: "Internal Graph path",
      workloads: this.cfg.mailboxCopy.workloads,
      modules: [
        "common",
        "azure-auth",
        "mailbox-copy",
        "exchange-client",
        "engine",
        "approval",
        "logging",
        "console",
      ],
      logging: {
        directory: this.resolveLogDir(),
        format: this.cfg.logging.format,
        oneFilePerRun: true,
        idMapManifest: "*.idmap.json",
        progressSidecar: "*.progress.json",
      },
      statusApi: {
        host: this.cfg.statusApi.host,
        port: this.cfg.statusApi.port,
        tokenEnv: this.cfg.statusApi.tokenEnv,
        routes: ["/health", "/v1/status", "/v1/status/:runId", "/v1/runs", "POST /v1/mailbox-jobs"],
      },
      approvalGate: {
        required: this.cfg.engine.requireApprovalRequestId,
        functionName: this.cfg.approval.functionName,
        entityName: this.cfg.approval.entityName,
        allowedStatuses: this.cfg.approval.allowedStatuses,
        tenantCentralActionsAvailable: ["approve", "reject", "expire_stale", "count_pending"],
        tenantCentralValidateAction: "not deployed yet — client tries validate then falls back to entity GET",
      },
      batching: {
        graphPageSizeFromEngineMaxBatchItemsCount: this.cfg.engine.maxBatchItemsCount,
        mailboxCopyDownloadBatchSizeBytes: this.cfg.mailboxCopy.downloadBatchSizeBytes,
        mailboxCopyDownloadBatchItems: this.cfg.mailboxCopy.downloadBatchItems,
        engineMaxBatchItemsSizeBytes: this.cfg.engine.maxBatchItemsSizeBytes,
        engineMaxBatchItemsCount: this.cfg.engine.maxBatchItemsCount,
      },
      throttling: {
        retryPolicySeconds: this.cfg.exchangeClient.powershell.retryPolicySeconds,
        uploadRetryCount: this.cfg.engine.uploadRetryCount,
        tooManyRequestsRetries: this.cfg.engine.uploadRetryCountOnTooManyRequests,
      },
      idMapping:
        "source Graph message id → target Graph message id (or provisional pending:mail:<sourceId> if write skipped)",
      graph: "primary mailbox-copy transport; listMailboxes retained on ExchangeClient for directory tooling",
    };
  }

  private openRunLog(job: MigrationJob): MigrationRunLogger {
    return new MigrationRunLogger({
      directory: this.resolveLogDir(),
      runId: job.id,
      maxLogFilesCount: this.cfg.engine.maxLogFilesCount,
      format: this.cfg.logging.format,
    });
  }

  private resolveLogDir(): string {
    const fromEnv = process.env[this.cfg.logging.directoryEnv]?.trim();
    const dir = fromEnv || this.cfg.logging.directory || "logs";
    return resolve(process.cwd(), dir);
  }

  private async enforceApprovalGate(job: MigrationJob): Promise<void> {
    if (!this.cfg.engine.requireApprovalRequestId) {
      return;
    }
    const id = job.approvalRequestId?.trim();
    if (!id) {
      throw new ApprovalGateError(
        `Job ${job.id} halted: approvalRequestId is missing. Refuse to start mailbox copy.`,
        { ok: false, requestId: "", reason: "missing approvalRequestId" },
      );
    }
    const validated = await this.assertValidApproval(id);
    job.approval = validated;
    job.approvalRequestId = validated.requestId;
  }

  private async assertValidApproval(requestId: string): Promise<ApprovalValidationResult> {
    const result = await this.approvals.validateForMigration(requestId);
    if (!result.ok) {
      throw new ApprovalGateError(
        `Job halted: invalid approval request (${result.reason || "validation failed"}).`,
        result,
      );
    }
    return result;
  }

  private batchesPerWorkloadCap(): number {
    return Math.max(1, Math.ceil(this.cfg.engine.maxBatchItemsCount / 5));
  }

  private requireJob(id: string): MigrationJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown job id: ${id}`);
    return job;
  }
}
