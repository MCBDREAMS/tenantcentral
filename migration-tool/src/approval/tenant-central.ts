import type { ApprovalChecker, ApprovalStatus, ApprovalValidationResult } from "./types.js";

export interface TenantCentralApprovalConfig {
  /** e.g. https://tenant-central-legacy.base44.app */
  appBaseUrl: string;
  /** Bearer / Base44 session token from env — never committed. */
  authToken: string;
  /**
   * Function name as deployed in Base44.
   * Remediation branch: approvalEngine (approve|reject|expire_stale|count_pending).
   * Live host historically returned 404 until that branch is deployed.
   */
  functionName?: string;
  /** Optional entity path fallback when validate action is not yet deployed. */
  entityName?: string;
  /** Accept only these statuses for mailbox copy (default: approved). */
  allowedStatuses?: ApprovalStatus[];
  fetchImpl?: typeof fetch;
}

/**
 * Client for Tenant Central approvals.
 *
 * What TC already provides (branch cursor/security-remediation-7178):
 * - Entity ApprovalRequest (status: pending|approved|rejected|expired|executed|execution_failed)
 * - Function approvalEngine actions: approve, reject, expire_stale, count_pending
 * - No dedicated validate/get action yet — approve/reject load by request_id internally
 *
 * This client:
 * 1. Prefers POST approvalEngine { action: "validate", request_id } when deployed
 * 2. Falls back to entity GET ApprovalRequest/{id} and checks status/expiry locally
 */
export class TenantCentralApprovalClient implements ApprovalChecker {
  private readonly functionName: string;
  private readonly entityName: string;
  private readonly allowed: Set<ApprovalStatus>;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly cfg: TenantCentralApprovalConfig) {
    this.functionName = cfg.functionName || "approvalEngine";
    this.entityName = cfg.entityName || "ApprovalRequest";
    this.allowed = new Set(cfg.allowedStatuses || ["approved"]);
    this.fetchFn = cfg.fetchImpl || fetch;
  }

  async validateForMigration(requestId: string): Promise<ApprovalValidationResult> {
    const id = String(requestId || "").trim();
    if (!id) {
      return { ok: false, requestId: "", reason: "approvalRequestId is missing" };
    }
    if (!this.cfg.appBaseUrl || !this.cfg.authToken) {
      return {
        ok: false,
        requestId: id,
        reason:
          "Tenant Central approval client is not configured (set TC_APPROVAL_APP_BASE_URL and TC_APPROVAL_AUTH_TOKEN)",
      };
    }

    const viaFunction = await this.tryValidateViaFunction(id);
    if (viaFunction) return viaFunction;

    return this.validateViaEntityGet(id);
  }

  private async tryValidateViaFunction(requestId: string): Promise<ApprovalValidationResult | null> {
    const url = this.functionUrl();
    const res = await this.fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cfg.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "validate", request_id: requestId }),
    });

    // Function missing on host (historical live 404) or unknown action → fall back.
    if (res.status === 404) return null;
    const body = await res.json().catch(() => ({}));
    if (res.status === 400 && /unknown action/i.test(String((body as { error?: string }).error || ""))) {
      return null;
    }

    if (!res.ok) {
      return {
        ok: false,
        requestId,
        reason: `approvalEngine validate failed: HTTP ${res.status} ${JSON.stringify(body)}`,
        raw: body,
      };
    }

    const status = String((body as { status?: string }).status || "") as ApprovalStatus;
    const expiresAt = (body as { expires_at?: string | null }).expires_at ?? null;
    if (this.isExpired(expiresAt)) {
      return { ok: false, requestId, status, expiresAt, reason: "Approval request has expired", raw: body };
    }
    if (!this.allowed.has(status)) {
      return {
        ok: false,
        requestId,
        status,
        expiresAt,
        reason: `Approval status must be one of [${[...this.allowed].join(", ")}] (got ${status || "unknown"})`,
        raw: body,
      };
    }
    return {
      ok: true,
      requestId,
      status,
      expiresAt,
      actionType: (body as { action_type?: string }).action_type,
      azureTenantId: (body as { azure_tenant_id?: string }).azure_tenant_id,
      raw: body,
    };
  }

  private async validateViaEntityGet(requestId: string): Promise<ApprovalValidationResult> {
    const url = `${this.cfg.appBaseUrl.replace(/\/$/, "")}/api/entities/${this.entityName}/${encodeURIComponent(requestId)}`;
    const res = await this.fetchFn(url, {
      headers: {
        Authorization: `Bearer ${this.cfg.authToken}`,
        Accept: "application/json",
      },
    });
    const body = await res.json().catch(() => ({}));

    if (res.status === 404) {
      return { ok: false, requestId, reason: "Approval request not found", raw: body };
    }
    if (!res.ok) {
      return {
        ok: false,
        requestId,
        reason: `ApprovalRequest entity GET failed: HTTP ${res.status}`,
        raw: body,
      };
    }

    const row = body as {
      id?: string;
      status?: ApprovalStatus;
      expires_at?: string | null;
      action_type?: string;
      azure_tenant_id?: string;
    };
    const status = row.status;
    const expiresAt = row.expires_at ?? null;

    if (this.isExpired(expiresAt)) {
      return { ok: false, requestId, status, expiresAt, reason: "Approval request has expired", raw: body };
    }
    if (!status || !this.allowed.has(status)) {
      return {
        ok: false,
        requestId,
        status,
        expiresAt,
        reason: `Approval status must be one of [${[...this.allowed].join(", ")}] (got ${status || "unknown"})`,
        raw: body,
      };
    }

    return {
      ok: true,
      requestId: row.id || requestId,
      status,
      expiresAt,
      actionType: row.action_type,
      azureTenantId: row.azure_tenant_id,
      raw: body,
    };
  }

  private functionUrl(): string {
    return `${this.cfg.appBaseUrl.replace(/\/$/, "")}/api/functions/${this.functionName}`;
  }

  private isExpired(expiresAt?: string | null): boolean {
    if (!expiresAt) return false;
    const ms = new Date(expiresAt).getTime();
    return !Number.isNaN(ms) && ms <= Date.now();
  }
}

/**
 * Local stand-in when TC is unreachable — only accepts explicitly allowlisted IDs.
 * Used for offline tests; production should use TenantCentralApprovalClient.
 */
export class AllowlistApprovalChecker implements ApprovalChecker {
  constructor(
    private readonly approvedIds: Set<string>,
    private readonly allowedStatuses: ApprovalStatus[] = ["approved"],
  ) {}

  async validateForMigration(requestId: string): Promise<ApprovalValidationResult> {
    const id = String(requestId || "").trim();
    if (!id) return { ok: false, requestId: "", reason: "approvalRequestId is missing" };
    if (!this.approvedIds.has(id)) {
      return { ok: false, requestId: id, reason: "Approval request id is not in the local allowlist / invalid" };
    }
    return { ok: true, requestId: id, status: this.allowedStatuses[0] || "approved" };
  }
}
