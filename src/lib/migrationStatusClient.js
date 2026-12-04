import { base44 } from "@/api/base44Client";

// Example call from any page or component:
//   const status = await fetchMigrationStatus(runId);
//   -> { runId, phase, status, itemsCopied, itemsTotal, percentComplete, currentMailbox, errors, ... }
// Omit runId to get the overall /v1/status summary.
export async function fetchMigrationStatus(runId) {
  const res = await base44.functions.invoke("migrationStatus", runId ? { runId } : {});
  return res.data;
}