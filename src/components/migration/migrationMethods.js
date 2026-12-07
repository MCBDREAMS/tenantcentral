// Per-workload migration method reference. Mirrors how each workload is actually
// moved by the engine so the migration sections state the method, what is copied
// and where the limits are.
export const workloadMethods = {
  aad_user: {
    method:
      "Microsoft Graph directory APIs — the account is created in the target tenant and its UPN is rewritten to the target domain.",
    copies: [
      "Display name, UPN, mail and account state",
      "Job title, department, office and phone numbers",
      "Usage location and licensed region",
      "On-premises immutable ID, so a synced object stays linked",
    ],
    notCopied: [
      "Passwords — a temporary password is issued and changed at first sign-in",
      "Licences and group-based assignments",
      "MFA methods and registered devices",
      "Mailbox content — that is the Exchange workload",
    ],
    limits: [
      "Both tenants need User.ReadWrite.All and Directory.ReadWrite.All",
      "Accounts already present in the target are skipped, never overwritten",
    ],
  },
  aad_group: {
    method:
      "Microsoft Graph directory APIs — the group is recreated in the target and its members and owners are mapped to target identities.",
    copies: [
      "Group name, description and mail nickname",
      "Group type: security or Microsoft 365, plus visibility",
      "Members and owners, mapped by target identity",
    ],
    notCopied: [
      "Dynamic membership rules that reference source-only attributes",
      "Nested groups beyond one level",
      "Teams or site content behind a Microsoft 365 group",
    ],
    limits: [
      "Group.ReadWrite.All and Directory.ReadWrite.All on both tenants",
      "Up to 200 members per group per run",
    ],
  },
  exchange_mailbox: {
    method:
      "Microsoft Graph mail APIs — settings, rules and folder contents are recreated in the target mailbox. Mailboxes above 5 GB are routed to a native cross-tenant move instead of a partial copy.",
    copies: [
      "Mailbox settings, time zone, language and automatic replies",
      "Inbox rules",
      "Folders and messages with attachments",
      "Full mail, calendar and contacts over a cross-tenant move",
    ],
    notCopied: [
      "Protected (encrypted) mail",
      "Folder-level permissions",
      "To Do and tasks",
      "Archive, group and public folders over Graph",
    ],
    limits: [
      "6 folders x 40 messages per run on the Graph path",
      "Plan on roughly 1.5 GB per mailbox per hour; keep a run under 800,000 items",
      "EWS is blocked from 1 Oct 2026 and retired 1 Apr 2027, so every path here is Graph or a native cross-tenant move",
    ],
  },
  sharepoint_site: {
    method:
      "SharePoint REST and Graph — the site, lists, libraries and permissions are rebuilt in the target from the source structure.",
    copies: [
      "Site, lists, columns and document libraries",
      "Files and folders, current version",
      "Item and site permissions where identities match",
      "Copy if newer on incremental runs, compared by modified date",
    ],
    notCopied: [
      "Version history and original authors per version",
      "Classic web parts, 2010 workflows and Nintex workflows",
      "Term-store columns and managed metadata terms",
      "Deletions and permission-only changes are not synced",
    ],
    limits: [
      "40 files and 60 MB per run, 25 lists, 15 permission grants",
      "Sites.FullControl.All and Files.ReadWrite.All on both tenants",
      "The packaged Migration API path needs a SharePoint-scoped token and storage container provisioning, so this build runs the direct path",
    ],
  },
  teams: {
    method:
      "Microsoft Graph — the team is created in migration mode, channel messages are posted with their original senders and dates, then migration is completed.",
    copies: [
      "Team, standard and private channels",
      "Members and owners, mapped to target identities",
      "Channel messages and replies, up to 100 per run",
      "Files through the connected SharePoint site",
    ],
    notCopied: [
      "Private chats — they need Chat.ReadWrite.All and a chat migration run",
      "Planner plans and tabs other than files",
      "Meeting recordings and live events",
    ],
    limits: [
      "Newest 50 conversations surface in Posts; full history comes from the generated Export API runbook",
      "ChannelMessage.Read.All on the source and Teamwork.Migrate.All on the target",
      "Throttled calls are retried automatically with Retry-After",
    ],
  },
};

export const workloadMethodFor = (workload) => workloadMethods[workload] || null;