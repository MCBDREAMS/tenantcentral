import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResolvedAzureApp, ToolConfig } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));

export function defaultConfigPath(): string {
  return join(here, "../../config/default.json");
}

export function loadConfig(path = process.env.TC_MIGRATE_CONFIG || defaultConfigPath()): ToolConfig {
  const raw = readFileSync(path, "utf8");
  const cfg = JSON.parse(raw) as ToolConfig;
  if (cfg.common.serverCertificateValidationDisabled) {
    console.warn(
      "[config] serverCertificateValidationDisabled=true is unsafe; prefer leaving TLS validation enabled.",
    );
  }
  return cfg;
}

function requireEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

/** Resolve Azure app registration credentials from env names declared in config. */
export function resolveAzureApp(cfg: ToolConfig, region: string): ResolvedAzureApp {
  const entry = cfg.azureAuth.regions[region];
  if (!entry) {
    throw new Error(`Unknown azureAuth region "${region}". Known: ${Object.keys(cfg.azureAuth.regions).join(", ")}`);
  }
  return {
    region,
    tenantId: requireEnv(entry.tenantIdEnv),
    clientId: requireEnv(entry.clientIdEnv),
    clientSecret: requireEnv(entry.clientSecretEnv),
  };
}
