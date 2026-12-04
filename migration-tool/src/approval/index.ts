export type {
  ApprovalChecker,
  ApprovalStatus,
  ApprovalValidationResult,
} from "./types.js";
export { ApprovalGateError } from "./types.js";
export {
  TenantCentralApprovalClient,
  AllowlistApprovalChecker,
  type TenantCentralApprovalConfig,
} from "./tenant-central.js";

import type { ToolConfig } from "../config/types.js";
import type { ApprovalChecker } from "./types.js";
import { AllowlistApprovalChecker, TenantCentralApprovalClient } from "./tenant-central.js";

/** Build the approval checker from config + env (Tenant Central first). */
export function createApprovalChecker(cfg: ToolConfig): ApprovalChecker {
  const appBaseUrl =
    process.env[cfg.approval.appBaseUrlEnv]?.trim() ||
    process.env.TC_APPROVAL_APP_BASE_URL?.trim() ||
    "";
  const authToken =
    process.env[cfg.approval.authTokenEnv]?.trim() ||
    process.env.TC_APPROVAL_AUTH_TOKEN?.trim() ||
    "";

  if (appBaseUrl && authToken) {
    return new TenantCentralApprovalClient({
      appBaseUrl,
      authToken,
      functionName: cfg.approval.functionName,
      entityName: cfg.approval.entityName,
      allowedStatuses: cfg.approval.allowedStatuses,
    });
  }

  const allow = (process.env.TC_APPROVAL_ALLOWLIST || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return new AllowlistApprovalChecker(new Set(allow), cfg.approval.allowedStatuses);
}
