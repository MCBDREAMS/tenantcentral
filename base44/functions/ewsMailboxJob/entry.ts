import { createClientFromRequest } from 'npm:@base44/sdk@0.8.52';
import { authorizeAdminAction, authorizePlatformAdmin } from '../../shared/rbacCheck.ts';
import { getJson } from '../../shared/largePayload.ts';
import { triggerEwsMailboxes, refreshEwsJob, ewsTriggerConfig, probeEwsTrigger } from '../../shared/ewsTrigger.ts';

// Mailbox CONTENT (mail, calendar, contacts, tasks, archives) is copied by the external EWS
// tool `tc-migrate` on the migration host — Graph has no mailbox-copy API. This function is the
// thin trigger + progress helper around it; identities, licensing, Teams/SharePoint/OneDrive
// stay in migrationEngine.

async function loadSelection(base44, batch) {
  if (batch.payload_file_uri) {
    const inputs = await getJson(base44, batch.payload_file_uri, 'migration-inputs');
    return inputs.selection || [];
  }
  return JSON.parse(batch.selection || '[]');
}

// Same gate migrationEngine uses for a batch: on-premises batches have no source tenant to
// scope against and are platform-admin only; cloud batches are gated on the tenant pair.
async function authorizeBatch(base44, user, batch) {
  if (batch.source_kind === 'onprem') return await authorizePlatformAdmin(base44, user);
  return await authorizeAdminAction(base44, user, [batch.source_azure_tenant_id, batch.target_azure_tenant_id]);
}

function jobView(job) {
  return {
    id: job.id,
    batch_id: job.batch_id,
    batch_name: job.batch_name,
    run_id: job.run_id,
    approval_request_id: job.approval_request_id || '',
    source_tenant_name: job.source_tenant_name || '',
    target_tenant_name: job.target_tenant_name || '',
    mailbox_count: job.mailbox_count || 0,
    mailboxes: JSON.parse(job.mailboxes || '[]'),
    status: job.status,
    phase: job.phase || '',
    percent_complete: job.percent_complete || 0,
    items_copied: job.items_copied || 0,
    items_total: job.items_total || 0,
    current_mailbox: job.current_mailbox || '',
    message: job.message || '',
    errors: JSON.parse(job.errors || '[]'),
    steps: JSON.parse(job.steps || '[]'),
    requires_host_endpoint: !!job.requires_host_endpoint,
    last_polled_at: job.last_polled_at || null,
    created_date: job.created_date,
    created_by: job.created_by || '',
  };
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { action } = body;

    // Start (or retry) the EWS mailbox-content job for a batch. One job covers every selected
    // mailbox pair; the host runs tc-migrate per pair under the returned run id.
    if (action === 'trigger') {
      if (!body.batch_id) return Response.json({ error: 'batch_id is required' }, { status: 400 });
      const batch = await base44.entities.MigrationBatch.get(body.batch_id).catch(() => null);
      if (!batch) return Response.json({ error: 'Batch not found' }, { status: 404 });
      const denied = await authorizeBatch(base44, user, batch);
      if (denied) return denied;
      if (batch.source_kind === 'onprem') {
        return Response.json({ error: 'On-premises batches have no Exchange Online mailbox to pull over EWS.' }, { status: 400 });
      }
      const selection = await loadSelection(base44, batch);
      const result = await triggerEwsMailboxes(base44, user, {
        batch,
        selection,
        approvalRequestId: body.approval_request_id || '',
      });
      return Response.json({
        success: !!result.ok,
        reason: result.reason || null,
        message: result.message,
        job: result.job ? jobView(result.job) : null,
        trigger_configured: ewsTriggerConfig().configured,
      }, { status: result.ok ? 200 : 202 });
    }

    // Jobs for one batch (Run & Report) or the most recent ones.
    if (action === 'list') {
      const limit = Math.min(Math.max(parseInt(body.limit, 10) || 20, 1), 100);
      const query = body.batch_id ? { batch_id: body.batch_id } : {};
      const page = await base44.entities.EwsMailboxJob.filter(query, { sort: '-created_date', limit });
      const jobs = (Array.isArray(page) ? page : page.items || []).map(jobView);
      return Response.json({ success: true, jobs, trigger_configured: ewsTriggerConfig().configured });
    }

    // Poll the EWS tool's status API for one job and persist what it reports.
    if (action === 'refresh') {
      if (!body.job_id) return Response.json({ error: 'job_id is required' }, { status: 400 });
      const job = await base44.entities.EwsMailboxJob.get(body.job_id).catch(() => null);
      if (!job) return Response.json({ error: 'Job not found' }, { status: 404 });
      const denied = await authorizeAdminAction(base44, user, [job.source_azure_tenant_id, job.target_azure_tenant_id]);
      if (denied) return denied;
      try {
        const updated = await refreshEwsJob(base44, job);
        return Response.json({ success: true, job: jobView(updated) });
      } catch (e) {
        // A status read that fails (tunnel down, unknown run) must not look like a job failure:
        // the stored job is returned unchanged with the read error alongside.
        return Response.json({ success: false, error: e.message, job: jobView(job) }, { status: 200 });
      }
    }

    // Safe readiness check: /health plus an empty-mailbox POST — no pair, so no copy starts.
    if (action === 'probe') {
      return Response.json({ success: true, ...(await probeEwsTrigger()) });
    }

    // The trigger contract, so the Run & Report screen can state what the host still needs.
    if (action === 'config') {
      const cfg = ewsTriggerConfig();
      return Response.json({
        success: true,
        trigger_configured: cfg.configured,
        base: cfg.base || '',
        tool_path: cfg.toolPath,
      });
    }

    return Response.json({ error: 'Unknown action: ' + action }, { status: 400 });
  } catch (err) {
    console.error('[ewsMailboxJob]', err?.message);
    return Response.json({ error: err?.message || 'Unexpected error' }, { status: 500 });
  }
}