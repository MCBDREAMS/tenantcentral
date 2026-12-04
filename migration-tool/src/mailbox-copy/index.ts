import type { ToolConfig } from "../config/types.js";
import { withRetry } from "../common/index.js";
import { MailboxIdMap } from "./id-map.js";

export type MailboxWorkload = "mail" | "calendar" | "contacts" | "tasks" | "archives";

export interface MailboxFolderRef {
  id: string;
  displayName: string;
  totalCount?: number;
}

export interface MailboxItemRef {
  id: string;
  subject?: string;
  sizeHint?: number;
}

export interface MailboxCopyBatch {
  workload: MailboxWorkload;
  folder: MailboxFolderRef;
  items: MailboxItemRef[];
  bytes: number;
  mailboxSmtp: string;
}

export interface MailboxCopyProgress {
  mailboxSmtp: string;
  targetMailboxSmtp: string;
  workload: MailboxWorkload;
  foldersProcessed: number;
  itemsSeen: number;
  itemsMapped: number;
  itemsWritten: number;
  bytesSeen: number;
  batches: MailboxCopyBatch[];
  skippedReason?: string;
}

export interface MailboxCopyHooks {
  onBatch?: (batch: MailboxCopyBatch) => void;
  onRetry?: (info: { label: string; attempt: number; waitMs: number; error: unknown }) => void;
}

interface GraphUser {
  id: string;
  mail?: string;
  userPrincipalName?: string;
  displayName?: string;
}

interface GraphMailFolder {
  id: string;
  displayName?: string;
  totalItemCount?: number;
  childFolderCount?: number;
}

interface GraphMessage {
  id: string;
  subject?: string;
  bodyPreview?: string;
  size?: number;
}

/**
 * Internal mailbox copy transport (Microsoft Graph).
 * Graph-only mailbox copy transport.
 */
export class GraphMailboxCopier {
  readonly idMap = new MailboxIdMap();
  private hooks: MailboxCopyHooks = {};

  constructor(private readonly cfg: ToolConfig) {}

  setHooks(hooks: MailboxCopyHooks): void {
    this.hooks = hooks;
  }

  get settings() {
    return {
      transport: "graph" as const,
      graphScope: this.cfg.azureAuth.graphScope,
      workloads: this.cfg.mailboxCopy.workloads,
      downloadBatchItems: this.cfg.mailboxCopy.downloadBatchItems,
      engineMaxBatchItemsCount: this.cfg.engine.maxBatchItemsCount,
    };
  }

  async probeConnectivity(
    mailboxSmtp: string,
    accessToken: string,
  ): Promise<{ ok: boolean; detail: string; userId?: string }> {
    try {
      const user = await this.resolveUser(mailboxSmtp, accessToken);
      const folders = await this.listMailFolders(user.id, accessToken, 5);
      return {
        ok: true,
        userId: user.id,
        detail: `Graph OK for ${mailboxSmtp}; resolved user ${user.id}; sampleFolderCount=${folders.length}`,
      };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Copy selected workloads from source mailbox to target via Graph.
   * Non-mail workloads are skipped until their Graph writers are implemented.
   */
  async copyAllWorkloads(opts: {
    sourceMailbox: string;
    targetMailbox: string;
    sourceToken: string;
    targetToken: string;
    workloads?: MailboxWorkload[];
    maxBatchesPerWorkload?: number;
    writeToTarget?: boolean;
  }): Promise<MailboxCopyProgress[]> {
    const workloads = (opts.workloads ?? (this.cfg.mailboxCopy.workloads as MailboxWorkload[])) || ["mail"];
    const results: MailboxCopyProgress[] = [];
    for (const workload of workloads) {
      if (workload !== "mail" && workload !== "archives") {
        results.push({
          mailboxSmtp: opts.sourceMailbox,
          targetMailboxSmtp: opts.targetMailbox,
          workload,
          foldersProcessed: 0,
          itemsSeen: 0,
          itemsMapped: 0,
          itemsWritten: 0,
          bytesSeen: 0,
          batches: [],
          skippedReason: `Workload "${workload}" is not implemented on the internal Graph copy path`,
        });
        continue;
      }
      results.push(
        await this.copyMailWorkload({
          ...opts,
          includeArchiveWellKnown: workload === "archives",
        }),
      );
    }
    return results;
  }

  private async copyMailWorkload(opts: {
    sourceMailbox: string;
    targetMailbox: string;
    sourceToken: string;
    targetToken: string;
    maxBatchesPerWorkload?: number;
    writeToTarget?: boolean;
    includeArchiveWellKnown?: boolean;
  }): Promise<MailboxCopyProgress> {
    const writeToTarget = opts.writeToTarget !== false;
    const maxBatches = opts.maxBatchesPerWorkload ?? Number.POSITIVE_INFINITY;
    const sourceUser = await this.resolveUser(opts.sourceMailbox, opts.sourceToken);
    const targetUser = await this.resolveUser(opts.targetMailbox, opts.targetToken);

    const sourceFolders = await this.listMailFolders(sourceUser.id, opts.sourceToken);
    const targetFolderByName = await this.ensureTargetFolders(
      targetUser.id,
      opts.targetToken,
      sourceFolders,
      writeToTarget,
    );

    const progress: MailboxCopyProgress = {
      mailboxSmtp: opts.sourceMailbox,
      targetMailboxSmtp: opts.targetMailbox,
      workload: opts.includeArchiveWellKnown ? "archives" : "mail",
      foldersProcessed: 0,
      itemsSeen: 0,
      itemsMapped: 0,
      itemsWritten: 0,
      bytesSeen: 0,
      batches: [],
    };

    let batchesEmitted = 0;
    const pageSize = Math.min(
      50,
      Math.max(1, this.cfg.engine.maxBatchItemsCount || this.cfg.mailboxCopy.downloadBatchItems || 25),
    );

    for (const folder of sourceFolders) {
      if (batchesEmitted >= maxBatches) break;
      // archives pass: only well-known archive-ish names; mail pass: skip archive root if present
      const name = (folder.displayName || "").toLowerCase();
      const isArchiveLike = name.includes("archive");
      if (opts.includeArchiveWellKnown && !isArchiveLike) continue;
      if (!opts.includeArchiveWellKnown && isArchiveLike) continue;

      let skipToken: string | undefined;
      let folderDone = false;
      while (!folderDone && batchesEmitted < maxBatches) {
        const page = await this.listMessages(sourceUser.id, folder.id, opts.sourceToken, pageSize, skipToken);
        const items: MailboxItemRef[] = page.messages.map((m) => ({
          id: m.id,
          subject: m.subject,
          sizeHint: typeof m.size === "number" ? m.size : undefined,
        }));

        if (items.length === 0) {
          folderDone = true;
          break;
        }

        let batchBytes = 0;
        const targetFolderId = targetFolderByName.get(folder.displayName || folder.id);

        for (const item of items) {
          if (!this.idMap.hasSource(item.id)) {
            this.idMap.set(item.id, `pending:mail:${item.id}`);
            progress.itemsMapped += 1;
          }

          if (writeToTarget && targetFolderId) {
            try {
              const mime = await this.getMessageMime(sourceUser.id, item.id, opts.sourceToken);
              batchBytes += mime.byteLength;
              const createdId = await this.createMessageFromMime(
                targetUser.id,
                targetFolderId,
                mime,
                opts.targetToken,
              );
              this.idMap.set(item.id, createdId);
              progress.itemsWritten += 1;
            } catch (err) {
              // Keep provisional mapping; continue remaining items.
              const message = err instanceof Error ? err.message : String(err);
              throw new Error(
                `Graph copy failed for message ${item.id} (${item.subject || "no subject"}): ${message}`,
              );
            }
          } else {
            batchBytes += item.sizeHint || 0;
          }
        }

        const batch: MailboxCopyBatch = {
          workload: progress.workload,
          folder: {
            id: folder.id,
            displayName: folder.displayName || folder.id,
            totalCount: folder.totalCount,
          },
          items,
          bytes: batchBytes,
          mailboxSmtp: opts.sourceMailbox,
        };
        progress.batches.push(batch);
        this.hooks.onBatch?.(batch);
        progress.itemsSeen += items.length;
        progress.bytesSeen += batchBytes;
        batchesEmitted += 1;

        skipToken = page.nextLink;
        if (!skipToken) folderDone = true;
      }
      progress.foldersProcessed += 1;
    }

    return progress;
  }

  private async resolveUser(smtpOrUpn: string, accessToken: string): Promise<GraphUser> {
    const encoded = encodeURIComponent(smtpOrUpn.trim());
    return this.graphJson<GraphUser>(
      `https://graph.microsoft.com/v1.0/users/${encoded}?$select=id,mail,userPrincipalName,displayName`,
      accessToken,
      "graph.resolveUser",
    );
  }

  private async listMailFolders(
    userId: string,
    accessToken: string,
    top = 100,
  ): Promise<MailboxFolderRef[]> {
    const out: MailboxFolderRef[] = [];
    let url: string | undefined =
      `https://graph.microsoft.com/v1.0/users/${userId}/mailFolders` +
      `?$top=${Math.min(Math.max(top, 1), 100)}` +
      `&$select=id,displayName,totalItemCount,childFolderCount`;

    while (url) {
      const page: { value?: GraphMailFolder[]; "@odata.nextLink"?: string } = await this.graphJson(
        url,
        accessToken,
        "graph.listMailFolders",
      );
      for (const f of page.value || []) {
        out.push({
          id: f.id,
          displayName: f.displayName || f.id,
          totalCount: f.totalItemCount,
        });
      }
      url = page["@odata.nextLink"];
    }
    return out;
  }

  private async ensureTargetFolders(
    targetUserId: string,
    targetToken: string,
    sourceFolders: MailboxFolderRef[],
    writeToTarget: boolean,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!writeToTarget) return map;

    const existing = await this.listMailFolders(targetUserId, targetToken);
    const byName = new Map(existing.map((f) => [f.displayName.toLowerCase(), f.id]));

    for (const folder of sourceFolders) {
      const key = folder.displayName.toLowerCase();
      let id = byName.get(key);
      if (!id) {
        // Well-known folders often already exist under localized names; create only when missing.
        try {
          const created = await this.graphJson<GraphMailFolder>(
            `https://graph.microsoft.com/v1.0/users/${targetUserId}/mailFolders`,
            targetToken,
            "graph.createMailFolder",
            {
              method: "POST",
              body: JSON.stringify({ displayName: folder.displayName }),
            },
          );
          id = created.id;
          byName.set(key, id);
        } catch {
          // Fall back to Inbox if create is denied / folder is well-known
          const inbox = byName.get("inbox");
          if (inbox) id = inbox;
        }
      }
      if (id) map.set(folder.displayName, id);
    }
    return map;
  }

  private async listMessages(
    userId: string,
    folderId: string,
    accessToken: string,
    top: number,
    nextLink?: string,
  ): Promise<{ messages: GraphMessage[]; nextLink?: string }> {
    const url =
      nextLink ||
      `https://graph.microsoft.com/v1.0/users/${userId}/mailFolders/${folderId}/messages` +
        `?$top=${top}&$select=id,subject,bodyPreview,size&$orderby=receivedDateTime desc`;
    const page = await this.graphJson<{ value?: GraphMessage[]; "@odata.nextLink"?: string }>(
      url,
      accessToken,
      "graph.listMessages",
    );
    return { messages: page.value || [], nextLink: page["@odata.nextLink"] };
  }

  private async getMessageMime(userId: string, messageId: string, accessToken: string): Promise<Buffer> {
    const retry = this.cfg.exchangeClient.powershell.retryPolicySeconds;
    return withRetry("graph.getMessageMime", retry, async () => {
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${userId}/messages/${messageId}/$value`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!res.ok) {
        throw new Error(`Graph MIME fetch failed: ${res.status} ${await res.text()}`);
      }
      return Buffer.from(await res.arrayBuffer());
    }, this.hooks.onRetry);
  }

  private async createMessageFromMime(
    targetUserId: string,
    targetFolderId: string,
    mime: Buffer,
    accessToken: string,
  ): Promise<string> {
    const retry = this.cfg.exchangeClient.powershell.retryPolicySeconds;
    return withRetry("graph.createMessageMime", retry, async () => {
      // Create in folder as a draft from MIME, then leave it (migration copy, not send).
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${targetUserId}/mailFolders/${targetFolderId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "text/plain",
            Prefer: 'IdType="ImmutableId"',
          },
          body: new Uint8Array(mime),
        },
      );
      if (!res.ok) {
        throw new Error(`Graph MIME create failed: ${res.status} ${await res.text()}`);
      }
      const data = (await res.json()) as { id?: string };
      if (!data.id) throw new Error("Graph MIME create returned no id");
      return data.id;
    }, this.hooks.onRetry);
  }

  private async graphJson<T>(
    url: string,
    accessToken: string,
    label: string,
    init?: { method?: string; body?: string },
  ): Promise<T> {
    const retry = this.cfg.exchangeClient.powershell.retryPolicySeconds;
    return withRetry(label, retry, async () => {
      const res = await fetch(url, {
        method: init?.method || "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
        },
        body: init?.body,
      });
      if (!res.ok) {
        throw new Error(`${label} failed: ${res.status} ${await res.text()}`);
      }
      if (res.status === 204) return {} as T;
      return (await res.json()) as T;
    }, this.hooks.onRetry);
  }
}

export { MailboxIdMap } from "./id-map.js";
