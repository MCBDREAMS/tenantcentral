import React from "react";
import { CloudCog } from "lucide-react";
import AgentChatPanel from "@/components/agents/AgentChatPanel";

const SUGGESTIONS = [
  "Plan a tenant-to-tenant migration for this tenant: mailboxes, OneDrive, SharePoint and Teams",
  "What has to be ready before we move AD users to Entra ID?",
  "Report on stale devices, MFA gaps and licence issues in this tenant",
  "Outline the cutover steps for Exchange mailboxes, shared mailboxes and mailbox rules",
  "Which SharePoint sites and Teams channels are the biggest, and which should move last?",
  "Build my weekly admin checklist with the PowerShell commands",
];

export default function CloudCopilot({ selectedTenant }) {
  return (
    <AgentChatPanel
      agentName="cloud_admin_copilot"
      title="Cloud Admin Copilot"
      subtitle="Migrations, reports and daily admin work across Entra ID, Intune, Exchange, Teams and SharePoint — live tenant data grounds every answer"
      icon={CloudCog}
      conversationName="Cloud Admin Copilot"
      emptyTitle="What are we working on?"
      emptyText="Ask about a tenant-to-tenant or AD-to-Entra migration, a SharePoint, Exchange or Teams move, a report, or a daily admin task. I read live tenant data first, then draft the answer."
      placeholder="Ask about a migration, a report, or a daily admin task..."
      suggestions={SUGGESTIONS}
      selectedTenant={selectedTenant}
    />
  );
}