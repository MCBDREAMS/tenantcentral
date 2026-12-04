import type { ToolConfig, ResolvedAzureApp } from "../config/types.js";
import { AzureAuthClient } from "../azure-auth/index.js";
import { GraphMailboxCopier } from "../mailbox-copy/index.js";
import { withRetry } from "../common/index.js";

export interface MailboxSummary {
  id: string;
  upn: string;
  primarySmtp: string;
  displayName?: string;
}

/**
 * Exchange / M365 façade.
 * Mailbox item operations use the internal Graph mailbox-copy path.
 */
export class ExchangeClient {
  /** Internal Graph-based mailbox copy transport. */
  readonly mailboxCopy: GraphMailboxCopier;
  private readonly auth: AzureAuthClient;

  constructor(
    private readonly cfg: ToolConfig,
    auth?: AzureAuthClient,
  ) {
    this.auth = auth ?? new AzureAuthClient(cfg.azureAuth);
    this.mailboxCopy = new GraphMailboxCopier(cfg);
  }

  get powershellPolicy() {
    return this.cfg.exchangeClient.powershell;
  }

  get retryPolicy() {
    return this.cfg.exchangeClient.powershell.retryPolicySeconds;
  }

  /** Graph token for internal mailbox copy + directory helpers. */
  async graphToken(app: ResolvedAzureApp) {
    return this.auth.acquireClientCredentials(app, "graph");
  }

  /** List mailboxes via Graph (directory). Used by tooling; copy path resolves users by SMTP. */
  async listMailboxes(app: ResolvedAzureApp, top = 50): Promise<MailboxSummary[]> {
    const token = await this.graphToken(app);
    return withRetry("graph.listMailboxes", this.retryPolicy, async () => {
      const url =
        `https://graph.microsoft.com/v1.0/users` +
        `?$select=id,displayName,mail,userPrincipalName,userType` +
        `&$top=${Math.min(Math.max(top, 1), 999)}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token.accessToken}` },
      });
      if (!res.ok) {
        throw new Error(`Graph users failed: ${res.status} ${await res.text()}`);
      }
      const data = (await res.json()) as {
        value?: Array<{
          id: string;
          displayName?: string;
          mail?: string;
          userPrincipalName?: string;
          userType?: string;
        }>;
      };
      return (data.value || [])
        .filter((u) => u.userType !== "Guest" && (u.mail || u.userPrincipalName))
        .map((u) => ({
          id: u.id,
          upn: u.userPrincipalName || "",
          primarySmtp: u.mail || u.userPrincipalName || "",
          displayName: u.displayName,
        }));
    });
  }

  describePowershellSessionPlan(): Record<string, unknown> {
    const ps = this.powershellPolicy;
    return {
      mode: "external-host",
      note: "Run Exchange Online PowerShell on a trusted host; this tool only publishes session limits.",
      getMailboxIgnoreDefaultScope: ps.getMailboxIgnoreDefaultScope,
      maxConnectionUptimeSeconds: ps.maxConnectionUptimeSeconds,
      connectionMaintainIntervalSeconds: ps.connectionMaintainIntervalSeconds,
      retryPolicySeconds: ps.retryPolicySeconds,
      validateStepIntervalSeconds: this.cfg.exchangeClient.connectionWizardValidateStepIntervalSeconds,
    };
  }
}
