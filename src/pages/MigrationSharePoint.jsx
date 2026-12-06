import React, { useState } from "react";
import { Globe } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import PageHeader from "@/components/shared/PageHeader";
import WorkloadWorkspace from "@/components/migration/WorkloadWorkspace";

export default function MigrationSharePoint({ tenants = [] }) {
  const [tab, setTab] = useState("sites");

  return (
    <Tabs value={tab} onValueChange={setTab}>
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
          note="The team is created in the target with its visibility, then channels and members are recreated. Channel message history needs the Teams Export API with Teamwork.Migrate.All — it is listed in the assessment findings."
        />
      </TabsContent>
    </Tabs>
  );
}