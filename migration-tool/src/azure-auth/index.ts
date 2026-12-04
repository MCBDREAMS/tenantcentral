import type { ToolConfig, ResolvedAzureApp } from "../config/types.js";

export interface TokenResult {
  accessToken: string;
  expiresOn: number;
  scope: string;
}

/**
 * Azure AD / Entra app-registration auth.
 * Pattern: public client IDs + permission lists live in config;
 * client secrets come only from environment (Tenant Central TC-S2/S3 remediation).
 */
export class AzureAuthClient {
  constructor(private readonly cfg: ToolConfig["azureAuth"]) {}

  permissionChecklist(): {
    graph: string[];
    certificateValidDays: number;
  } {
    return {
      graph: [...this.cfg.requiredGraphApplicationPermissions],
      certificateValidDays: this.cfg.appCertificateValidTimeDays,
    };
  }

  tokenUrl(tenantId: string): string {
    return `${this.cfg.authorityHost.replace(/\/$/, "")}/${tenantId}/oauth2/v2.0/token`;
  }

  async acquireClientCredentials(
    app: ResolvedAzureApp,
    scope: "graph" = "graph",
  ): Promise<TokenResult> {
    const scopeValue = this.cfg.graphScope;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: app.clientId,
      client_secret: app.clientSecret,
      scope: scopeValue,
    });

    const res = await fetch(this.tokenUrl(app.tenantId), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        `Token acquisition failed for region=${app.region}: ${data.error || res.status} ${data.error_description || ""}`.trim(),
      );
    }

    return {
      accessToken: data.access_token,
      expiresOn: Date.now() + (data.expires_in ?? 3600) * 1000,
      scope: scopeValue,
    };
  }
}
