import React from "react";
import { Activity } from "lucide-react";
import PageHeader from "@/components/shared/PageHeader";
import TcMigrateStatusPanel from "@/components/migration/TcMigrateStatusPanel";

export default function EwsMigrationStatus() {
  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl">
      <PageHeader
        title="EWS Migration Status"
        subtitle="Live progress from the external tc-migrate serve-status host. Available any time, not only inside the migration wizard."
        icon={Activity}
      />
      <TcMigrateStatusPanel />
      <p className="text-xs text-muted-foreground">
        Reads the existing <span className="font-medium text-foreground">migrationStatus</span> proxy — status only.
        Mailbox copy execution stays on the migration host, never inside a Base44 function.
      </p>
    </div>
  );
}