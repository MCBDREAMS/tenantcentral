import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { authorizeAdminAction } from '../../shared/rbacCheck.ts';
import {
  resolveTenantIdentity,
  startConnection,
  verifyConnection,
  findConnection,
  listConnections,
  listSourceMailboxes,
} from '../../shared/sourceConnection.ts';

// Automatic Office 365 source connection: the ONLY credential path for new source
// tenants in the migration wizard and the Tenants UI. Resolves a tenant, hands the
// Global Administrator a consent link, then proves the consent and stores the
// connection. No client secret is ever entered, imported or exported here.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = body.action;

    // A source connection exists before its Tenant record does, so there is no
    // tenant to scope against: the gate is the app licence plus a non-readonly
    // admin role. Proof of access to the tenant itself is the Global Administrator
    // consent this flow requires — verified with a token before anything is stored
    // as live.
    const denied = await authorizeAdminAction(base44, user, []);
    if (denied) return denied;

    if (action === 'resolve') {
      const identity = await resolveTenantIdentity(body.tenant);
      const connection = await findConnection(base44, identity.azure_tenant_id);
      return Response.json({ success: true, identity, connection });
    }

    if (action === 'start') {
      const connection = await startConnection(base44, user, {
        azure_tenant_id: body.azure_tenant_id,
        domain: body.domain,
      });
      return Response.json({ success: true, connection });
    }

    if (action === 'verify') {
      if (!body.connection_id) return Response.json({ error: 'connection_id is required' }, { status: 400 });
      const connection = await base44.entities.SourceConnection
        .get(body.connection_id)
        .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!connection) return Response.json({ error: 'Connection not found' }, { status: 404 });
      const result = await verifyConnection(base44, user, connection);
      return Response.json(result, { status: result.success ? 200 : 202 });
    }

    if (action === 'list') {
      const connections = await listConnections(base44);
      return Response.json({ success: true, connections });
    }

    // Screen 7 — live mailbox inventory for the migrate / don't-migrate selection. Scoped to
    // the tenant being read, so a scoped admin cannot enumerate a tenant they do not manage.
    if (action === 'mailboxes') {
      const deniedTenant = await authorizeAdminAction(base44, user, [body.azure_tenant_id]);
      if (deniedTenant) return deniedTenant;
      const inventory = await listSourceMailboxes(base44, body.azure_tenant_id);
      return Response.json({ success: true, ...inventory });
    }

    return Response.json({ error: 'Unknown action: ' + action }, { status: 400 });
  } catch (err) {
    console.error('[sourceConnection]', err?.message);
    return Response.json({ error: err?.message || 'Unexpected error' }, { status: 500 });
  }
}