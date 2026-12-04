/**
 * Server-side CRUD for TenantCredential secrets.
 *
 * Plaintext client_secret / password are accepted only on write, encrypted
 * immediately, and never returned to the browser. Backend callers that need
 * decrypted material use action "resolve" (admin/service only).
 */
import { createClientFromRequest } from "npm:@base44/sdk@0.8.25";
import { authorizePlatformAdmin } from "../../shared/rbacCheck.ts";
import { encryptSecret } from "../../shared/secretCrypto.ts";

function redact(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const {
    client_secret_enc: _c,
    password_enc: _p,
    client_secret: _legacySecret,
    password: _legacyPassword,
    ...safe
  } = row as Record<string, unknown>;
  return {
    ...safe,
    has_client_secret: Boolean(_c || _legacySecret),
    has_password: Boolean(_p || _legacyPassword),
  };
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth
      .me()
      .catch((e: any) => (e?.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    // Platform admin for mutating / resolving secrets. Owners may list their own redacted rows.
    if (action === "list") {
      const rows = user.role === "admin"
        ? await base44.asServiceRole.entities.TenantCredential.list("-updated_date", 200)
        : await base44.entities.TenantCredential.list("-updated_date", 200);
      return Response.json({ success: true, credentials: (rows || []).map(redact) });
    }

    if (action === "upsert") {
      const denied = await authorizePlatformAdmin(base44, user);
      if (denied) return denied;

      const label = String(body.label || "").trim();
      if (!label) {
        return Response.json({ error: "label is required" }, { status: 400 });
      }

      const clientSecretEnc = body.client_secret != null && body.client_secret !== ""
        ? await encryptSecret(String(body.client_secret))
        : undefined;
      const passwordEnc = body.password != null && body.password !== ""
        ? await encryptSecret(String(body.password))
        : undefined;

      const payload: Record<string, unknown> = {
        label,
        role: body.role || "both",
        auth_method: body.auth_method || "app_registration",
        azure_tenant_id: body.azure_tenant_id || "",
        domain: body.domain || "",
        client_id: body.client_id || "",
        username: body.username || "",
        notes: body.notes || "",
      };

      if (clientSecretEnc !== undefined) {
        payload.client_secret_enc = clientSecretEnc;
        payload.has_client_secret = Boolean(clientSecretEnc);
        // Clear any legacy plaintext field if Base44 still has it in storage.
        payload.client_secret = null;
      }
      if (passwordEnc !== undefined) {
        payload.password_enc = passwordEnc;
        payload.has_password = Boolean(passwordEnc);
        payload.password = null;
      }

      let saved;
      if (body.id) {
        saved = await base44.asServiceRole.entities.TenantCredential.update(body.id, payload);
      } else {
        saved = await base44.asServiceRole.entities.TenantCredential.create(payload);
      }
      return Response.json({ success: true, credential: redact(saved) });
    }

    if (action === "delete") {
      const denied = await authorizePlatformAdmin(base44, user);
      if (denied) return denied;
      if (!body.id) return Response.json({ error: "id is required" }, { status: 400 });
      await base44.asServiceRole.entities.TenantCredential.delete(body.id);
      return Response.json({ success: true });
    }

    // One-shot: re-encrypt any legacy plaintext rows still on the entity.
    // Decryption for Graph/migration stays in shared/tenantCredentialStore.ts
    // so plaintext never leaves a backend function response.
    if (action === "migrate_plaintext") {
      const denied = await authorizePlatformAdmin(base44, user);
      if (denied) return denied;

      const rows = await base44.asServiceRole.entities.TenantCredential.list(undefined, 500);
      let migrated = 0;
      for (const row of rows || []) {
        const patch: Record<string, unknown> = {};
        if (row.client_secret && !row.client_secret_enc) {
          patch.client_secret_enc = await encryptSecret(row.client_secret);
          patch.client_secret = null;
          patch.has_client_secret = true;
        }
        if (row.password && !row.password_enc) {
          patch.password_enc = await encryptSecret(row.password);
          patch.password = null;
          patch.has_password = true;
        }
        if (Object.keys(patch).length === 0) continue;
        await base44.asServiceRole.entities.TenantCredential.update(row.id, patch);
        migrated += 1;
      }
      return Response.json({ success: true, migrated });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    console.error("[tenantCredentials]", err?.message || err);
    return Response.json({ error: err?.message || "Internal error" }, { status: 500 });
  }
});
