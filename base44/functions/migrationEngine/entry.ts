import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { authorizeAdminAction } from '../../shared/rbacCheck.ts';
import { targetDomain, tokenFor } from '../../shared/migrationCommon.ts';
import {
  assessWorkload,
  discoverGroups,
  discoverMailboxes,
  discoverSites,
  discoverTeams,
  discoverUsers,
  migrateGroup,
  migrateMailbox,
  migrateSite,
  migrateTeam,
  migrateUser,
} from '../../shared/migrationWorkloads.ts';
import { buildPowershell } from '../../shared/migrationPowershell.ts';
import { dryRunMigration } from '../../shared/migrationDryRun.ts';

const DISCOVERY = {
  aad_user: discoverUsers,
  aad_group: discoverGroups,
  exchange_mailbox: discoverMailboxes,
  sharepoint_site: discoverSites,
  teams: discoverTeams,
};

// How many items one invocation processes before handing control back to the UI.
// The page keeps calling until nothing is left, so no request nears the 5 minute limit.
const BATCH_SIZE = {
  aad_user: 25,
  aad_group: 8,
  exchange_mailbox: 3,
  sharepoint_site: 2,
  teams: 2,
};

const ALL_WORKLOADS = ['aad_user', 'aad_group', 'exchange_mailbox', 'sharepoint_site', 'teams'];

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function parseWorkloads(project) {
  const list = parseJson(project?.workloads, null);
  if (Array.isArray(list) && list.length) return list.filter((w) => ALL_WORKLOADS.includes(w));
  return ALL_WORKLOADS;
}

async function runWorkload({ workload, task, srcToken, tgtToken, domain, incrementalFrom, forceBatch }) {
  const common = { srcToken, tgtToken, sourceId: task.source_id, domain, incrementalFrom, forceBatch };
  switch (workload) {
    case 'aad_user':
      return await migrateUser(common);
    case 'aad_group':
      return await migrateGroup(common);
    case 'exchange_mailbox':
      return await migrateMailbox(common);
    case 'sharepoint_site':
      return await migrateSite(common);
    case 'teams':
      return await migrateTeam(common);
    default:
      throw new Error(`Unknown workload ${workload}`);
  }
}

// Discovery results are written as pending tasks so every device and every
// administrator sees the same discovered items, not just the browser that ran it.
async function persistDiscovered(base44, project, workload, items) {
  const existing = await base44.entities.MigrationTask.filter({
    project_id: project.id,
    workload,
  });
  const seen = new Set(existing.map((task) => task.source_id));
  const fresh = [];
  for (const item of items) {
    const sourceId = String(item?.source_id || '').trim();
    if (!sourceId || seen.has(sourceId)) continue;
    seen.add(sourceId);
    fresh.push({
      project_id: project.id,
      project_name: project.name,
      workload,
      item_name: item.name || item.identifier || sourceId,
      identifier: item.identifier || '',
      source_id: sourceId,
      detail: item.detail || '',
      status: 'pending',
      mode: project.mode || 'full',
    });
  }
  for (let index = 0; index < fresh.length; index += 100) {
    await base44.entities.MigrationTask.bulkCreate(fresh.slice(index, index + 100));
  }
  return fresh.length;
}

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '').trim();
    const projectId = String(body?.project_id || '').trim();
    const workload = String(body?.workload || '').trim();

    if (!action) return Response.json({ error: 'action is required' }, { status: 400 });
    if (!projectId) return Response.json({ error: 'project_id is required' }, { status: 400 });

    const project = await base44.entities.MigrationProject.get(projectId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!project) return Response.json({ error: 'Migration project not found' }, { status: 404 });

    const denied = await authorizeAdminAction(base44, user, [
      project.source_azure_tenant_id,
      project.target_azure_tenant_id,
    ]);
    if (denied) return denied;

    const touchProject = (patch) =>
      base44.entities.MigrationProject.update(projectId, {
        last_activity: new Date().toISOString(),
        ...patch,
      });

    // ── PowerShell runbook ───────────────────────────────────────────────────
    if (action === 'powershell') {
      if (!workload) return Response.json({ error: 'workload is required' }, { status: 400 });
      return Response.json({ script: buildPowershell(workload, project) });
    }

    const srcToken = await tokenFor(base44, project.source_azure_tenant_id);

    // ── Assessment (covers every workload in scope, so no workload is needed) ──
    if (action === 'assess') {
      const tgtToken = await tokenFor(base44, project.target_azure_tenant_id);
      const findings = [];
      for (const scope of parseWorkloads(project)) {
        const results = await assessWorkload({ srcToken, tgtToken, workload: scope });
        findings.push(...results);
      }
      await touchProject({
        assessment_report: JSON.stringify(findings),
        status: findings.some((f) => !f.ok && f.check.includes('connectivity')) ? 'draft' : 'ready',
      });
      return Response.json({ success: true, findings });
    }

    if (!workload) return Response.json({ error: 'workload is required' }, { status: 400 });
    const discover = DISCOVERY[workload];
    if (!discover) return Response.json({ error: `Unknown workload ${workload}` }, { status: 400 });

    // ── Discovery ────────────────────────────────────────────────────────────
    if (action === 'discover') {
      const items = await discover(srcToken);
      const created = await persistDiscovered(base44, project, workload, items);
      return Response.json({ success: true, workload, items, created });
    }

    // Dry runs are isolated from every entity update and Graph migration handler.
    if (action === 'dry_run') {
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length || items.length > 500 || items.some((item) => !item || typeof item.source_id !== 'string' || !item.source_id.trim() || item.source_id.length > 500)) {
        return Response.json({ error: 'Select between 1 and 500 valid source items for a dry run.' }, { status: 400 });
      }
      const tgtToken = await tokenFor(base44, project.target_azure_tenant_id);
      return Response.json(await dryRunMigration({ workload, items, srcToken, tgtToken, forceBatch: body.force_batch === true }));
    }

    // ── Run / incremental sync ───────────────────────────────────────────────
    if (action === 'run' || action === 'sync') {
      // Groups map their members to target accounts by UPN, so the users must be
      // created in the target first. Block a group run while user migration is
      // still outstanding instead of returning groups with every member skipped.
      if (workload === 'aad_group' && action === 'run') {
        const outstandingUsers = await base44.entities.MigrationTask.filter({
          project_id: projectId,
          workload: 'aad_user',
          status: { $in: ['pending', 'in_progress'] },
        });
        if (outstandingUsers.length) {
          return Response.json({
            error: `Migrate users first: ${outstandingUsers.length} user task(s) are still pending in this project. Run the user migration, then start the groups.`,
          }, { status: 400 });
        }
      }

      const tgtToken = await tokenFor(base44, project.target_azure_tenant_id);
      const domain = await targetDomain(tgtToken);
      const incremental = action === 'sync' || body?.incremental === true;

      let items = Array.isArray(body?.items) ? body.items : [];
      if (action === 'sync') {
        const existing = await base44.entities.MigrationTask.filter({
          project_id: projectId,
          workload,
          status: { $in: ['completed', 'needs_review'] },
        });
        // Mailboxes routed to a cross-tenant move are not part of the Graph sync.
        items = existing
          .filter((task) => parseJson(task.checkpoint, {}).mode !== 'cross_tenant_move')
          .map((task) => ({
            source_id: task.source_id,
            name: task.item_name,
            identifier: task.identifier,
          }));
        if (!items.length) {
          return Response.json({ success: true, processed: [], remaining: [], skipped: 0 });
        }
      }

      const limit = BATCH_SIZE[workload] || 10;
      const processed = [];
      let skipped = 0;
      let index = 0;

      await touchProject({ status: 'running' });

      while (index < items.length && processed.length < limit) {
        const item = items[index++];
        const sourceId = String(item?.source_id || '').trim();
        if (!sourceId) {
          skipped++;
          continue;
        }

        let task = null;
        const existing = await base44.entities.MigrationTask.filter({
          project_id: projectId,
          workload,
          source_id: sourceId,
        });
        task = existing[0] || null;

        if (task && task.status === 'completed' && !incremental) {
          skipped++;
          continue;
        }

        if (!task) {
          task = await base44.entities.MigrationTask.create({
            project_id: projectId,
            project_name: project.name,
            workload,
            item_name: item.name || item.identifier || sourceId,
            identifier: item.identifier || '',
            source_id: sourceId,
            status: 'pending',
            mode: incremental ? 'incremental' : 'full',
          });
        }

        const incrementalFrom = incremental ? task.last_sync : null;
        await base44.entities.MigrationTask.update(task.id, {
          status: 'in_progress',
          phase: incremental ? 'incremental sync' : 'migrating',
          mode: incremental ? 'incremental' : 'full',
          started_at: new Date().toISOString(),
          error: '',
        });

        try {
          const result = await runWorkload({
            workload,
            task,
            srcToken,
            tgtToken,
            domain,
            incrementalFrom,
            forceBatch: body?.force_batch === true,
          });

          const updated = await base44.entities.MigrationTask.update(task.id, {
            status: result.status || 'completed',
            phase: result.phase || 'done',
            target_id: result.target_id || '',
            items_total: result.items_total || 0,
            items_migrated: result.items_migrated || 0,
            items_failed: result.items_failed || 0,
            bytes_total: result.bytes_total || 0,
            bytes_migrated: result.bytes_migrated || 0,
            checkpoint: JSON.stringify(result.checkpoint || {}),
            log: JSON.stringify(result.log || []),
            error: result.error || '',
            completed_at: new Date().toISOString(),
            last_sync: new Date().toISOString(),
          });
          processed.push(updated);
        } catch (error) {
          // A crashed batch still leaves a step entry, so the failure shows up in
          // the migration log stream with its message and timestamp.
          const previousLog = parseJson(task.log, []);
          const failed = await base44.entities.MigrationTask.update(task.id, {
            status: 'failed',
            phase: 'failed',
            error: error.message,
            log: JSON.stringify([
              ...(Array.isArray(previousLog) ? previousLog : []),
              {
                at: new Date().toISOString(),
                step: incremental ? 'incremental sync' : 'migration',
                error: error.message,
              },
            ]),
            completed_at: new Date().toISOString(),
          });
          processed.push(failed);
        }
      }

      const remaining = items.slice(index);
      await touchProject({
        status: remaining.length ? 'running' : 'completed',
        mode: incremental ? 'incremental' : project.mode || 'full',
      });

      return Response.json({
        success: true,
        incremental,
        processed: processed.map((task) => ({
          id: task.id,
          item_name: task.item_name,
          status: task.status,
          items_migrated: task.items_migrated,
          items_failed: task.items_failed,
          error: task.error,
        })),
        remaining,
        skipped,
      });
    }

    return Response.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}