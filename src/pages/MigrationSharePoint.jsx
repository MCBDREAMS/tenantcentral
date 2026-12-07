import React, { useState } from "react";
import { Globe } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import PageHeader from "@/components/shared/PageHeader";
import WorkloadWorkspace from "@/components/migration/WorkloadWorkspace";

export default function MigrationSharePoint({ tenants = [] }) {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get("tab") === "teams" ? "teams" : "sites");

  return (
    <Tabs value={tab} onValueChange={(value) => {
      setTab(value);
      const params = new URLSearchParams(window.location.search);
      params.set("tab", value);
      window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
    }}>
      <div className="px-6 pt-6 max-w-7xl mx-auto">
        <PageHeader
          title="SharePoint & Teams content migration"
          subtitle="Sites, libraries, lists, metadata, permissions and Teams structure"
          icon={Globe}
          actions={
            <TabsList>
              <TabsTrigger value="sites">SharePoint sites</TabsTrigger>
              <TabsTrigger value="teams">Microsoft Teams</TabsTrigger>
            </TabsList>
          }
        />
      </div>

      <TabsContent value="sites">
        <WorkloadWorkspace
          hideHeader
          workload="sharepoint_site"
          title="SharePoint sites"
          subtitle="Sites, document libraries, lists, metadata and permissions"
          icon={Globe}
          tenants={tenants}
          note="The target site is provisioned on the target tenant's SharePoint host, then lists and metadata columns are recreated, document library folders and files are copied with their content, and site permission grants are mapped to target identities where they exist. Version history requires the SharePoint Migration API (SPO) — the generated runbook includes it."
        />
      </TabsContent>

      <TabsContent value="teams">
        <WorkloadWorkspace
          hideHeader
          workload="teams"
          title="Microsoft Teams"
          subtitle="Teams, channels and membership"
          icon={Globe}
          tenants={tenants}
          note="The team is created in the target with its visibility, then channels and members are recreated. When the source channel messages are readable, the team is created in migration mode and channel message history imports with it (up to 100 messages per run), then the team is finalised. Without ChannelMessage.Read.All and Teamwork.Migrate.All the structure still migrates and the runbook covers the history."
        />
      </TabsContent>
    </Tabs>
  );
}