import { decodeRoles } from './tenantAuth.ts';

// Read-only preflight. Never call a migration handler or any Graph write here.
async function read(token, path, optional = false) {
  const response = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error(`Graph ${response.status}: ${(await response.text()).slice(0, 1200)}`);
  return await response.json();
}

const enc = encodeURIComponent;
const TARGET_PERMISSIONS = {
  aad_user: [['User.ReadWrite.All', 'Directory.ReadWrite.All']],
  aad_group: [['Group.ReadWrite.All', 'Directory.ReadWrite.All']],
  exchange_mailbox: [['Mail.ReadWrite'], ['MailboxSettings.ReadWrite']],
  sharepoint_site: [['Sites.FullControl.All']],
  teams: [['Team.Create', 'Teamwork.Migrate.All'], ['Group.ReadWrite.All', 'Directory.ReadWrite.All'], ['Channel.Create', 'Channel.ReadWrite.All', 'Teamwork.Migrate.All']],
};
const LIMITS = {
  aad_user: 'Would create the target user and map its hybrid immutable ID. Existing target users are skipped.',
  aad_group: 'Would create a group and map up to 200 source members to existing target users.',
  exchange_mailbox: 'Graph copy is limited to six folders and 40 messages per folder per run, with attachments under 3 MB. A cross-tenant move requires the Exchange runbook.',
  sharepoint_site: 'Would provision or resolve the target site and copy bounded lists, current-version documents and mapped permissions. Version history requires the SharePoint Migration API.',
  teams: 'Would create a team, channels and mapped memberships. Message import is limited to 100 messages per run when migration permissions are available.',
};

async function check(result, name, operation, severity = 'blocker') {
  try {
    const value = await operation();
    result.checks.push({ check: name, ok: true, detail: 'Readable', severity });
    return value;
  } catch (error) {
    result.checks.push({ check: name, ok: false, detail: error.message, severity });
    return null;
  }
}

async function targetUser(token, upn, mail) {
  for (const candidate of [...new Set([upn, mail].filter(Boolean))]) {
    const user = await read(token, `/users/${enc(candidate)}?$select=id,userPrincipalName`, true);
    if (user) return user;
  }
  return null;
}

export async function dryRunMigration({ workload, items, srcToken, tgtToken, forceBatch }) {
  const roles = decodeRoles(tgtToken);
  const common = [];
  for (const alternatives of TARGET_PERMISSIONS[workload] || []) {
    const ok = alternatives.some((permission) => roles.includes(permission));
    common.push({ check: 'Target application permission', ok, severity: 'blocker', detail: `${ok ? 'Granted' : 'Missing'}: ${alternatives.join(' or ')}` });
  }
  let domain = '';
  if (['aad_user', 'aad_group', 'exchange_mailbox', 'teams'].includes(workload)) {
    try {
      const data = await read(tgtToken, '/domains?$select=id,isDefault,isVerified');
      const domains = (data.value || []).filter((entry) => entry.isVerified);
      domain = (domains.find((entry) => entry.id.endsWith('.onmicrosoft.com')) || domains.find((entry) => entry.isDefault) || domains[0])?.id || '';
      common.push({ check: 'Target verified domain', ok: !!domain, severity: 'blocker', detail: domain || 'No verified target domain found.' });
    } catch (error) {
      common.push({ check: 'Target verified domain', ok: false, severity: 'blocker', detail: error.message });
    }
  }
  const results = [];
  // A caller gets a bounded page and a remaining queue, just like migration runs.
  const batch = items.slice(0, 10);
  for (let offset = 0; offset < batch.length; offset += 3) {
    const page = await Promise.all(batch.slice(offset, offset + 3).map(async (item) => {
      const result = { source_id: item.source_id, item_name: item.name || item.identifier || item.source_id, checks: common.map((entry) => ({ ...entry })), plan: LIMITS[workload] };
      const id = enc(item.source_id);
      const collection = workload === 'aad_group' || workload === 'teams' ? 'groups' : workload === 'sharepoint_site' ? 'sites' : 'users';
      const fields = collection === 'groups' ? 'id,displayName,mailEnabled,securityEnabled,groupTypes' : collection === 'sites' ? 'id,displayName,webUrl' : 'id,displayName,userPrincipalName,mail';
      const source = await check(result, 'Source object', () => read(srcToken, `/${collection}/${id}?$select=${fields}`));
      if (source) {
        if (workload === 'aad_user' || workload === 'exchange_mailbox') {
          const original = source.userPrincipalName || source.mail || '';
          const upn = domain ? `${original.split('@')[0]}@${domain}` : '';
          const target = await check(result, 'Target user lookup', () => targetUser(tgtToken, upn, source.mail));
          const lookup = result.checks[result.checks.length - 1];
          if (lookup.ok) lookup.detail = target ? `Matched ${target.userPrincipalName}` : `No existing target user (${upn || 'domain unavailable'})`;
          if (workload === 'aad_user' && target) result.plan = `Would skip: target account ${target.userPrincipalName} already exists.`;
          if (workload === 'exchange_mailbox') {
            result.checks.push({ check: 'Target mailbox prerequisite', ok: !!target, severity: 'blocker', detail: target ? 'Matching target user exists; mailbox access is checked below.' : 'Migrate and license the target user, then provision its mailbox before starting.' });
            await check(result, 'Source mailbox settings', () => read(srcToken, `/users/${id}/mailboxSettings`));
            await check(result, 'Source mail folders', () => read(srcToken, `/users/${id}/mailFolders?$top=1&$select=id`));
            if (target) {
              await check(result, 'Target mailbox settings', () => read(tgtToken, `/users/${enc(target.id)}/mailboxSettings`));
              await check(result, 'Target mail folders', () => read(tgtToken, `/users/${enc(target.id)}/mailFolders?$top=1&$select=id`));
            }
            if (forceBatch) result.plan = 'The live run flags this mailbox for a cross-tenant move and may copy settings/rules; it does not execute New-MigrationBatch. Complete the move using the Exchange runbook.';
            result.checks.push({ check: 'Copy scope', ok: false, severity: 'warning', detail: 'This preflight does not verify mailbox size, Exchange move configuration, or full-content fidelity. Review the copy limits and runbook.' });
          }
        }
        if (workload === 'aad_group' || workload === 'teams') {
          await check(result, 'Source membership', () => read(srcToken, `/groups/${id}/members?$top=1&$select=id`));
          const filter = enc(`displayName eq '${String(source.displayName || '').replace(/'/g, "''")}'`);
          const matches = await check(result, 'Target group lookup', () => read(tgtToken, `/groups?$filter=${filter}&$select=id&$top=1`));
          if (matches?.value?.length) result.checks.push({ check: 'Name collision', ok: false, severity: 'warning', detail: 'A target group with the same display name exists. The current engine may create another group or team; review before starting.' });
          result.checks.push({ check: 'Member mapping', ok: false, severity: 'warning', detail: 'Membership was sampled only. Migrate users first; individual member mappings are resolved during the live run.' });
          if (workload === 'aad_group' && source.mailEnabled && !(source.groupTypes || []).includes('Unified')) result.checks.push({ check: 'Group type', ok: false, severity: 'blocker', detail: 'Graph cannot create distribution or mail-enabled security groups. Use Exchange Online tooling.' });
          if (workload === 'teams') {
            await check(result, 'Source channels', () => read(srcToken, `/teams/${id}/channels?$select=id&$top=1`));
            const history = decodeRoles(srcToken).includes('ChannelMessage.Read.All') && roles.includes('Teamwork.Migrate.All');
            result.checks.push({ check: 'Channel history permissions', ok: history, severity: 'warning', detail: history ? 'History permission claims are present; actual message import remains subject to Graph limits.' : 'History permissions are incomplete; the live engine may migrate structure only.' });
          }
        }
        if (workload === 'sharepoint_site') {
          await check(result, 'Source document library', () => read(srcToken, `/sites/${id}/drive/root/children?$top=1&$select=id`));
          await check(result, 'Source lists', () => read(srcToken, `/sites/${id}/lists?$top=1&$select=id`));
          await check(result, 'Target SharePoint root', () => read(tgtToken, '/sites/root?$select=id,webUrl'));
          result.checks.push({ check: 'Copy scope', ok: false, severity: 'warning', detail: 'This is a read-only preflight, not a target-site creation test. It does not validate every file, list, permission mapping or version.' });
        }
      }
      result.status = result.checks.some((entry) => !entry.ok && entry.severity === 'blocker') ? 'blocked' : result.checks.some((entry) => !entry.ok) ? 'review' : 'ready';
      return result;
    }));
    results.push(...page);
  }
  return { dry_run: true, results, remaining: items.slice(batch.length), notice: 'Read-only preflight. No tenant objects, migration statuses or checkpoints were changed. Permission claims do not guarantee a live write will succeed.' };
}