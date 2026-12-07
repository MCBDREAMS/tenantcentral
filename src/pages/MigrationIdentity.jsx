import React, { useState } from "react";
import { Users } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import PageHeader from "@/components/shared/PageHeader";
import WorkloadWorkspace from "@/components/migration/WorkloadWorkspace";

export default function MigrationIdentity({ tenants = [] }) {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get("tab") === "groups" ? "groups" : "users");

  return (
    <Tabs value={tab} onValueChange={(value) => {
      setTab(value);
      const params = new URLSearchParams(window.location.search);
      params.set("tab", value);
      window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
    }}>
      <div className="px-6 pt-6 max-w-7xl mx-auto">
        <PageHeader
          title="Azure AD identity migration"
          subtitle="Users and groups copied into the target tenant over Microsoft Graph"
          icon={Users}
          actions={
            <TabsList>
              <TabsTrigger value="users">Users</TabsTrigger>
              <TabsTrigger value="groups">Groups</TabsTrigger>
            </TabsList>
          }
        />
      </div>

      <TabsContent value="users">
        <WorkloadWorkspace
          hideHeader
          workload="aad_user"
          title="Users"
          subtitle="Azure AD user objects"
          icon={Users}
          tenants={tenants}
          note="Users are created with a generated temporary password (visible in each task's step log), their hybrid immutable ID is mapped for identity continuity, and existing accounts are skipped."
        />
      </TabsContent>

      <TabsContent value="groups">
        <WorkloadWorkspace
          hideHeader
          workload="aad_group"
          title="Groups"
          subtitle="Security and Microsoft 365 groups"
          icon={Users}
          tenants={tenants}
          note="Users are migrated before groups: groups are created with their type, mail and visibility, then source members are mapped to the target accounts created in the user step."
        />
      </TabsContent>
    </Tabs>
  );
}