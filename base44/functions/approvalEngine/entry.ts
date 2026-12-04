import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// The approval gate used by three callers:
//   - the Approval Queue page and the sidebar badge (approve / reject / count_pending)
//   - the scheduled "Expire Stale Approval Requests" workflow (expire_stale)
//   - tc-migrate on the migration host, which refuses mailbox copy unless the id it was given
//     is approved and not expired (validate)
const ADMIN_ACTIONS = new Set(['approve', 'reject', 'expire_stale']);

function isExpired(expiresAt?: string | null) {
  if (!expiresAt) return false;
  const ms = new Date(expiresAt).getTime();
  return !Number.isNaN(ms) && ms <= Date.now();
}

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const isAdmin = user.role === 'admin';
    // The expiry workflow reaches this function through the legacy automation layer, which does
    // not send an `action`; expire_stale is its only automated caller.
    const action = String(body?.action || '').trim() || (isAdmin ? 'expire_stale' : '');
    const requestId = String(body?.request_id || body?.requestId || body?.id || '').trim();

    if (!action) return Response.json({ error: 'action is required' }, { status: 400 });
    if (ADMIN_ACTIONS.has(action) && !isAdmin) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (action === 'count_pending') {
      const count = await base44.entities.ApprovalRequest.count({ status: 'pending' });
      return Response.json({ count });
    }

    if (action === 'expire_stale') {
      const page = await base44.asServiceRole.entities.ApprovalRequest.filter(
        { status: 'pending' },
        { limit: 500 },
      );
      const items = Array.isArray(page) ? page : page.items || [];
      const due = items.filter((r: any) => isExpired(r.expires_at));
      if (due.length) {
        await base44.asServiceRole.entities.ApprovalRequest.bulkUpdate(
          due.map((r: any) => ({ id: r.id, status: 'expired' })),
        );
      }
      return Response.json({ expired: due.length, checked: items.length });
    }

    if (!requestId) return Response.json({ error: 'request_id is required' }, { status: 400 });
    const record = await base44.entities.ApprovalRequest.get(requestId).catch((e) =>
      e.status === 404 ? null : Promise.reject(e),
    );
    if (!record) return Response.json({ error: 'Approval request not found' }, { status: 404 });

    const expired = isExpired(record.expires_at);

    if (action === 'validate') {
      // tc-migrate reads status + expires_at and accepts only "approved".
      return Response.json({
        request_id: record.id,
        status: record.status === 'pending' && expired ? 'expired' : record.status,
        expires_at: record.expires_at || null,
        action_type: record.action_type,
        tenant_id: record.tenant_id || null,
        azure_tenant_id: record.azure_tenant_id || null,
        requested_by: record.requested_by || null,
        allowed: record.status === 'approved' && !expired,
      });
    }

    if (action === 'approve') {
      if (record.status !== 'pending') {
        return Response.json({ error: `Approval request is already ${record.status}` }, { status: 409 });
      }
      if (expired) return Response.json({ error: 'Approval request has expired' }, { status: 409 });
      if (String(record.requested_by || '').toLowerCase() === String(user.email || '').toLowerCase()) {
        return Response.json({ error: 'You cannot approve your own request' }, { status: 403 });
      }
      const updated = await base44.asServiceRole.entities.ApprovalRequest.update(record.id, {
        status: 'approved',
        approver_email: user.email,
        approved_at: new Date().toISOString(),
      });
      return Response.json({ success: true, request: updated });
    }

    if (action === 'reject') {
      if (record.status !== 'pending') {
        return Response.json({ error: `Approval request is already ${record.status}` }, { status: 409 });
      }
      const updated = await base44.asServiceRole.entities.ApprovalRequest.update(record.id, {
        status: 'rejected',
        approver_email: user.email,
        rejection_reason: String(body?.rejection_reason || '').trim() || 'Rejected by approver',
      });
      return Response.json({ success: true, request: updated });
    }

    return Response.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}