/** Mirrors Tenant Central ApprovalRequest.status enum. */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "executed"
  | "execution_failed";

export interface ApprovalValidationResult {
  ok: boolean;
  requestId: string;
  status?: ApprovalStatus;
  reason?: string;
  expiresAt?: string | null;
  actionType?: string;
  azureTenantId?: string;
  raw?: unknown;
}

/**
 * Pluggable gate used by the migration engine.
 * Production wiring targets Tenant Central's approvalEngine / ApprovalRequest.
 */
export interface ApprovalChecker {
  validateForMigration(requestId: string): Promise<ApprovalValidationResult>;
}

export class ApprovalGateError extends Error {
  constructor(
    message: string,
    readonly result?: ApprovalValidationResult,
  ) {
    super(message);
    this.name = "ApprovalGateError";
  }
}
