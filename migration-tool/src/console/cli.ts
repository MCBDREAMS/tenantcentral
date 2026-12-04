#!/usr/bin/env node
import { resolve } from "node:path";
import { createMigrationStack } from "../index.js";
import { resolveAzureApp, loadConfig, defaultConfigPath } from "../config/load.js";
import { startStatusServer } from "../status/server.js";
import { buildJobProgress, RunNotFoundError } from "../status/progress.js";

function usage(): never {
  console.log(`Tenant Central Migration Tool (Graph mailbox-copy)

Usage:
  tc-migrate doctor                 Show architecture + permission checklist
  tc-migrate ps-plan                Show PowerShell session policy (external host)
  tc-migrate validate-approval <id> Validate a Tenant Central ApprovalRequest id
  tc-migrate mailbox-copy <src> <tgt> --approval <id> [--max-batches <n>] [--dry-discover]
                                    Internal Graph mailbox copy (halted unless approval valid)
  tc-migrate dry-run ...            Alias: mailbox-copy with --dry-discover (1 batch, no writes)
  tc-migrate status [run-id]        Print progress JSON from logs (no server)
  tc-migrate serve-status [--port N]
                                    Run pollable status HTTP API (Bearer token required)

Azure auth (copy/source): TC_MIGRATION_CLIENT_ID / TC_MIGRATION_CLIENT_SECRET / TC_SOURCE_TENANT_ID
Azure auth (copy/target): TC_TARGET_CLIENT_ID / TC_TARGET_CLIENT_SECRET / TC_TARGET_TENANT_ID
Status API token: TC_STATUS_API_TOKEN
Config: config/default.json (override with TC_MIGRATE_CONFIG)
`);
  process.exit(1);
}

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  return args[i + 1];
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === "-h" || cmd === "--help") usage();

  const stack = createMigrationStack();

  if (cmd === "doctor") {
    console.log(
      JSON.stringify(
        {
          product: stack.config.product,
          architecture: stack.engine.describeArchitecture(),
          permissions: stack.azureAuth.permissionChecklist(),
          common: {
            connectionLimit: stack.common.connectionLimit,
            tlsValidationEnabled: stack.common.tlsValidationEnabled,
            maxMessageSizeBytes: stack.common.maxMessageSizeBytes,
          },
          mailboxCopy: stack.exchange.mailboxCopy.settings,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "ps-plan") {
    console.log(JSON.stringify(stack.exchange.describePowershellSessionPlan(), null, 2));
    return;
  }

  if (cmd === "validate-approval") {
    const id = rest[0];
    if (!id) usage();
    const result = await stack.approvals.validateForMigration(id);
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 2);
  }

  if (cmd === "status") {
    const cfg = stack.config;
    const logDir = resolve(
      process.cwd(),
      process.env[cfg.logging.directoryEnv]?.trim() || cfg.logging.directory || "logs",
    );
    try {
      const progress = buildJobProgress(logDir, rest[0]);
      console.log(JSON.stringify(progress, null, 2));
    } catch (err) {
      if (err instanceof RunNotFoundError) {
        console.error(JSON.stringify({ error: "Run not found", runId: err.runId, message: err.message }, null, 2));
        process.exit(2);
      }
      throw err;
    }
    return;
  }

  if (cmd === "serve-status") {
    const cfg = loadConfig(process.env.TC_MIGRATE_CONFIG || defaultConfigPath());
    const portFlag = flagValue(rest, "--port");
    const port = portFlag ? Number(portFlag) : cfg.statusApi.port;
    const token = process.env[cfg.statusApi.tokenEnv]?.trim() || process.env.TC_STATUS_API_TOKEN?.trim() || "";
    const logDir = resolve(
      process.cwd(),
      process.env[cfg.logging.directoryEnv]?.trim() || cfg.logging.directory || "logs",
    );
    startStatusServer({
      config: cfg,
      logDirectory: logDir,
      port,
      host: cfg.statusApi.host,
      token,
    });
    return;
  }

  if (cmd === "mailbox-copy" || cmd === "dry-run") {
    const src = rest[0];
    const tgt = rest[1];
    if (!src || !tgt) usage();
    const approval = flagValue(rest, "--approval");
    const maxBatchesRaw = flagValue(rest, "--max-batches");
    const maxBatches = maxBatchesRaw ? Number(maxBatchesRaw) : undefined;
    const dryDiscover = cmd === "dry-run" || rest.includes("--dry-discover");

    try {
      const job = stack.engine.createJob({
        sourceMailbox: src,
        targetMailbox: tgt,
        approvalRequestId: approval,
      });
      const sourceApp = resolveAzureApp(stack.config, "global");
      let targetApp;
      try {
        targetApp = resolveAzureApp(stack.config, "target");
      } catch {
        targetApp = sourceApp;
      }
      const result = dryDiscover
        ? await stack.engine.runDryRun(job.id, sourceApp, { targetApp })
        : await stack.engine.runMailboxCopy(job.id, sourceApp, {
            maxBatchesPerWorkload: maxBatches,
            targetApp,
            writeToTarget: true,
          });
      console.log(
        JSON.stringify(
          {
            job: result,
            logFile: result.logFile,
            manifestPath: result.manifestPath,
            transport: "graph-mailbox-copy",
            idMapSample: stack.exchange.mailboxCopy.idMap.entries().slice(0, 5),
          },
          null,
          2,
        ),
      );
      if (result.status === "failed") process.exit(2);
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exit(2);
    }
    return;
  }

  usage();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
