import { createClientFromRequest } from "npm:@base44/sdk@0.8.25";
import { assertLicense } from "../../shared/licenseCheck.ts";
import { authorizeAdminAction } from "../../shared/rbacCheck.ts";

const APPROVER_ROLES = new Set([
  "approval_admin",
  "security_admin",
  "global_admin",
]);

function normEmail(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

/**
 * Approvals are dual-control. Platform admins always qualify; otherwise the
 * caller must hold an active approval_admin / security_admin / global_admin
 * AdminRole and pass the usual tenant/license gate.
 */
async function authorizeApprover(
  base44: any,
  user: { email: string; role?: string },
  azureTenantId: string | null | undefined,
): Promise<Response | null> {
  if (user.role === "admin") {
    return assertLicense(base44);
  }

  const roles = await base44.asServiceRole.entities.AdminRole.filter({
    user_email: user.email,
    is_active: true,
  }).catch(() => []);
  const adminRole = roles[0];
  if (!adminRole || !APPROVER_ROLES.has(adminRole.role)) {
    return Response.json(
      { error: "Forbidden: approval privileges required" },
      { status: 403 },
    );
  }

  return authorizeAdminAction(base44, user, [azureTenantId]);
}

async function loadRequest(base44: any, requestId: string) {
  if (!requestId) return null;
  try {
    return await base44.asServiceRole.entities.ApprovalRequest.get(requestId);
  } catch (e: any) {
    if (e?.status === 404 || e?.status === 403) return null;
    throw e;
  }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    // Scheduled workflow invokes expire_stale without an interactive user.
    // Only that action may proceed without auth.me(); everything else requires login.
    const user = await base44.auth
      .me()
      .catch((e: any) => (e?.status === 401 ? null : Promise.reject(e)));

    if (action === "expire_stale") {
      if (user) {
        const denied = await authorizeApprover(base44, user, null);
        if (denied) return denied;
      }

      const pending = await base44.asServiceRole.entities.ApprovalRequest.filter(
        { status: "pending" },
        "-requested_at",
        200,
      ).catch(() => []);

      const now = Date.now();
      let expired = 0;
      for (const reqRow of pending) {
        if (!reqRow.expires_at) continue;
        const expMs = new Date(reqRow.expires_at).getTime();
        if (Number.isNaN(expMs) || expMs > now) continue;
        await base44.asServiceRole.entities.ApprovalRequest.update(reqRow.id, {
          status: "expired",
        });
        expired += 1;
      }

      return Response.json({
        success: true,
        expired,
        checked: pending.length,
      });
    }

    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (action === "count_pending") {
      const denied = await authorizeApprover(base44, user, null);
      if (denied) return denied;

      const pending = await base44.asServiceRole.entities.ApprovalRequest.filter(
        { status: "pending" },
        "-requested_at",
        200,
      ).catch(() => []);

      return Response.json({ success: true, count: pending.length });
    }

    if (action === "approve" || action === "reject") {
      const requestId = String(body.request_id || "");
      const request = await loadRequest(base44, requestId);
      if (!request) {
        return Response.json({ error: "Approval request not found" }, { status: 404 });
      }

      const denied = await authorizeApprover(
        base44,
        user,
        request.azure_tenant_id || null,
      );
      if (denied) return denied;

      if (request.status !== "pending") {
        return Response.json(
          { error: `Request is not pending (status=${request.status})` },
          { status: 409 },
        );
      }

      if (request.expires_at) {
        const expMs = new Date(request.expires_at).getTime();
        if (!Number.isNaN(expMs) && expMs <= Date.now()) {
          await base44.asServiceRole.entities.ApprovalRequest.update(request.id, {
            status: "expired",
          });
          return Response.json(
            { error: "Request has expired" },
            { status: 409 },
          );
        }
      }

      const actor = normEmail(user.email);
      if (!actor) {
        return Response.json({ error: "Authenticated user has no email" }, { status: 400 });
      }

      // Dual-control: never allow the requester to approve their own request.
      // Reject-by-requester is also blocked to prevent clearing pending work without review.
      if (normEmail(request.requested_by) === actor) {
        return Response.json(
          { error: "Cannot approve or reject your own request" },
          { status: 403 },
        );
      }

      if (action === "approve") {
        // Ignore client-supplied approver_email — always bind to the authenticated user.
        await base44.asServiceRole.entities.ApprovalRequest.update(request.id, {
          status: "approved",
          approver_email: user.email,
          approved_at: new Date().toISOString(),
          rejection_reason: null,
        });
        return Response.json({ success: true, status: "approved", request_id: request.id });
      }

      const reason = String(body.rejection_reason || "").trim();
      if (!reason) {
        return Response.json(
          { error: "rejection_reason is required" },
          { status: 400 },
        );
      }

      await base44.asServiceRole.entities.ApprovalRequest.update(request.id, {
        status: "rejected",
        approver_email: user.email,
        approved_at: new Date().toISOString(),
        rejection_reason: reason,
      });
      return Response.json({ success: true, status: "rejected", request_id: request.id });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    console.error("[approvalEngine]", err?.message || err);
    return Response.json({ error: err?.message || "Internal error" }, { status: 500 });
  }
});
