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
      note="Each run copies mailbox settings, inbox rules and up to six folders of messages (with attachments under 3 MB) into the matching target mailbox. Incremental sync copies only mail received since the last run. For mailboxes above ~5 GB use the generated PowerShell runbook and a cross-tenant migration batch."
    />
  );
}