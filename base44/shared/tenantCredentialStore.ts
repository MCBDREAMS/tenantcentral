/**
 * Server-only helpers to decrypt TenantCredential rows for backend Graph/migration
 * use. Do not call from the browser — use tenantCredentials list/upsert instead.
 */
import { decryptSecret } from "./secretCrypto.ts";

export async function resolveTenantCredential(
  base44: any,
  credentialId: string,
): Promise<{
  id: string;
  label?: string;
  role?: string;
  auth_method?: string;
  azure_tenant_id?: string;
  domain?: string;
  client_id?: string;
  username?: string;
  client_secret: string;
  password: string;
} | null> {
  if (!credentialId) return null;
  const row = await base44.asServiceRole.entities.TenantCredential.get(credentialId)
    .catch(() => null);
  if (!row) return null;

  const client_secret = await decryptSecret(row.client_secret_enc || row.client_secret || "");
  const password = await decryptSecret(row.password_enc || row.password || "");

  await base44.asServiceRole.entities.TenantCredential.update(row.id, {
    last_used_at: new Date().toISOString(),
  }).catch(() => {});

  return {
    id: row.id,
    label: row.label,
    role: row.role,
    auth_method: row.auth_method,
    azure_tenant_id: row.azure_tenant_id,
    domain: row.domain,
    client_id: row.client_id,
    username: row.username,
    client_secret,
    password,
  };
}
