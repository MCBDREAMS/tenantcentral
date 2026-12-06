import React from "react";
import { Mail } from "lucide-react";
import WorkloadWorkspace from "@/components/migration/WorkloadWorkspace";

export default function MigrationMailbox({ tenants = [] }) {
  return (
    <WorkloadWorkspace
      workload="exchange_mailbox"
      title="Exchange 365 mailbox migration"
      subtitle="Mailbox settings, inbox rules, folders, messages and attachments"
      icon={Mail}
      tenants={tenants}
      batchToggle={{
        label: "Cross-tenant move",
        description:
          "Route the selected mailboxes to New-MigrationBatch instead of the Graph copy — use it for mailboxes above ~5 GB, or when the size report is not permitted.",
      }}
      note="Each run copies mailbox settings, inbox rules and up to six folders of messages (with attachments under 3 MB) into the matching target mailbox, and incremental sync copies only mail received since the last run. Mailboxes above ~5 GB (when the mailbox usage report is readable) are routed to a cross-tenant move instead of a partial copy: the task is flagged for review with the New-MigrationBatch command from the Exchange runbook."
    />
  );
}