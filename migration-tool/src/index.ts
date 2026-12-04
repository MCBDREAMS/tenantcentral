export { loadConfig, resolveAzureApp, defaultConfigPath } from "./config/load.js";
export type { ToolConfig, ResolvedAzureApp } from "./config/types.js";
export { CommonRuntime, sleep, withRetry } from "./common/index.js";
export { AzureAuthClient } from "./azure-auth/index.js";
export { GraphMailboxCopier, MailboxIdMap } from "./mailbox-copy/index.js";
export type {
  MailboxWorkload,
  MailboxCopyProgress,
  MailboxCopyBatch,
  MailboxFolderRef as GraphMailboxFolderRef,
  MailboxItemRef as GraphMailboxItemRef,
} from "./mailbox-copy/index.js";
export { ExchangeClient } from "./exchange-client/index.js";
export { MigrationEngine } from "./engine/index.js";
export type { MigrationJob, CreateJobInput, JobStatus } from "./engine/index.js";
export {
  createApprovalChecker,
  TenantCentralApprovalClient,
  AllowlistApprovalChecker,
  ApprovalGateError,
} from "./approval/index.js";
export type { ApprovalChecker, ApprovalStatus, ApprovalValidationResult } from "./approval/index.js";
export { MigrationRunLogger } from "./logging/run-logger.js";
export { findRunManifest, loadRunManifest } from "./logging/run-manifest.js";
export type { RunManifest, IdMapRecord } from "./logging/run-manifest.js";
export { startStatusServer } from "./status/server.js";
export { buildJobProgress, listJobProgress, RunNotFoundError } from "./status/progress.js";
export type { JobProgress, JobPhase } from "./status/progress.js";

import { loadConfig } from "./config/load.js";
import { CommonRuntime } from "./common/index.js";
import { AzureAuthClient } from "./azure-auth/index.js";
import { ExchangeClient } from "./exchange-client/index.js";
import { MigrationEngine } from "./engine/index.js";
import { createApprovalChecker } from "./approval/index.js";

/** Wire all modules from a single config file (CodeTwo multi-*.config pattern, consolidated). */
export function createMigrationStack(configPath?: string) {
  const config = loadConfig(configPath);
  const common = new CommonRuntime(config.common);
  const azureAuth = new AzureAuthClient(config.azureAuth);
  const exchange = new ExchangeClient(config, azureAuth);
  const approvals = createApprovalChecker(config);
  const engine = new MigrationEngine(config, exchange, approvals);
  return { config, common, azureAuth, exchange, approvals, engine };
}
