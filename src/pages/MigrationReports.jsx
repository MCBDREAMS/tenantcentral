import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { BarChart2, Download, RefreshCw, Loader2, AlertCircle, ShieldCheck, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/shared/PageHeader";
import ProjectBar from "@/components/migration/ProjectBar";
import TaskTable from "@/components/migration/TaskTable";
import useMigrationProject from "@/hooks/useMigrationProject";
import { WORKLOAD_LABELS, statusMeta } from "@/components/migration/taskStatus";
import { exportToCSV } from "@/components/shared/exportUtils";
import TenantConsentPanel from "@/components/migration/TenantConsentPanel";
import MigrationDryRunReport from "@/components/migration/MigrationDryRunReport";
import MigrationStartDialog from "@/components/migration/MigrationStartDialog";
import useMigrationExecution from "@/hooks/useMigrationExecution";

export default function MigrationReports({ tenants = [] }) {
  const { projects, project, projectId, select, loading, reload } = useMigrationProject();
  const [tasks, setTasks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [startTasks, setStartTasks] = useState(null);

  const loadTasks = async () => {
    if (!projectId) {
      setTasks([]);
      return;
    }
    const page = await base44.entities.MigrationTask.filter(
      { project_id: projectId },
      { sort: "-created_date", limit: 300 },
    );
    setTasks(page.items || []);
  };

  const execution = useMigrationExecution({ project, onChanged: async () => { await loadTasks(); await reload(); } });
  useEffect(() => { setStartTasks(null); }, [projectId]);

  useEffect(() => {
    loadTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projects]);

  const refresh = async () => {
    setBusy(true);
    await loadTasks();
    setBusy(false);
  };

  const byWorkload = useMemo(() => {
    const map = new Map();
    tasks.forEach((task) => {
      const current = map.get(task.workload) || {
        workload: task.workload,
        total: 0,
        completed: 0,
        failed: 0,
        needs_review: 0,
        objects: 0,
        objects_failed: 0,
      };
      current.total += 1;
      if (task.status === "completed") current.completed += 1;
      if (task.status === "failed") current.failed += 1;
      if (task.status === "needs_review") current.needs_review += 1;
      current.objects += Number(task.items_migrated) || 0;
      current.objects_failed += Number(task.items_failed) || 0;
      map.set(task.workload, current);
    });
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [tasks]);

  const incremental = useMemo(
    () =>
      tasks
        .filter((t) => t.mode === "incremental" || (t.checkpoint && t.checkpoint !== "{}"))
        .sort((a, b) => String(b.last_sync || "").localeCompare(String(a.last_sync || "")))
        .slice(0, 12),
    [tasks],
  );

  const findings = (() => {
    if (!project?.assessment_report) return [];
    try {
      const parsed = JSON.parse(project.assessment_report);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  const exportTasks = () =>
    exportToCSV(
      tasks.map((t) => ({
        workload: WORKLOAD_LABELS[t.workload] || t.workload,
        item: t.item_name,
        identifier: t.identifier,
        status: statusMeta(t.status).label,
        mode: t.mode,
        objects_total: t.items_total,
        objects_migrated: t.items_migrated,
        objects_failed: t.items_failed,
        bytes_migrated: t.bytes_migrated,
        last_sync: t.last_sync,
        error: t.error,
      })),
      `migration-report-${project?.name || "project"}`.replace(/[^a-z0-9-]/gi, "_"),
    );

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <PageHeader
        title="Migration reporting"
        subtitle="Per-workload progress, failures, incremental sync history and export"
        icon={BarChart2}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={refresh} disabled={!projectId || busy} className="gap-2">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={exportTasks} disabled={tasks.length === 0} className="gap-2">
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </div>
        }
      />

      <ProjectBar projects={projects} project={project} select={select} tenants={tenants} onChanged={reload} />
      <TenantConsentPanel key={projectId || "none"} project={project} onChanged={reload} />

      {!loading && !project && (
        <div className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-4">
          Select or create a migration project to see its reporting.
        </div>
      )}

      {project && (
        <>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mb-6">
            <div className="px-4 py-3 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-700">Workload summary</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    {["Workload", "Tasks", "Completed", "Failed", "Needs review", "Objects copied", "Object failures"].map((h) => (
                      <th
                        key={h}
                        className="text-left px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {byWorkload.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-400">
                        No migration tasks recorded for this project yet.
                      </td>
                    </tr>
                  )}
                  {byWorkload.map((row) => (
                    <tr key={row.workload} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2.5 font-medium text-slate-800">
                        {WORKLOAD_LABELS[row.workload] || row.workload}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">{row.total}</td>
                      <td className="px-3 py-2.5 text-emerald-700">{row.completed}</td>
                      <td className="px-3 py-2.5 text-red-600">{row.failed}</td>
                      <td className="px-3 py-2.5 text-amber-700">{row.needs_review}</td>
                      <td className="px-3 py-2.5 text-slate-700">{row.objects}</td>
                      <td className="px-3 py-2.5 text-slate-500">{row.objects_failed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-slate-700">All migration tasks</h2>
            <span className="text-xs text-slate-400">{tasks.length} record(s)</span>
          </div>
          {execution.message && <p role="status" className="text-sm text-foreground bg-muted rounded-lg p-3 mb-4">{execution.message}</p>}
          {execution.error && <p role="alert" className="text-sm text-destructive border border-destructive/30 rounded-lg p-3 mb-4">{execution.error}</p>}
          <MigrationDryRunReport report={execution.report} />
          <div className="mb-6">
            <TaskTable tasks={tasks} emptyMessage="No tasks yet — discover items from one of the workload pages."
              busy={execution.busy} onStart={(task) => setStartTasks([task])} onDryRun={(task) => execution.execute("dry_run", [task])} />
          </div>
          <MigrationStartDialog tasks={startTasks} project={project} onClose={() => setStartTasks(null)} onConfirm={() => { const queue = startTasks; setStartTasks(null); execution.execute("run", queue); }} />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-3">
                <Clock className="h-4 w-4 text-slate-500" />
                <h2 className="text-sm font-semibold text-slate-700">Incremental sync history</h2>
              </div>
              {incremental.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No incremental sync recorded. Run a full migration, then use “Incremental sync” on a workload
                  page to copy only what changed.
                </p>
              ) : (
                <ul className="space-y-2">
                  {incremental.map((task) => {
                    const meta = statusMeta(task.status);
                    return (
                      <li key={task.id} className="flex items-start justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-700 truncate">{task.item_name}</p>
                          <p className="text-slate-400">
                            {WORKLOAD_LABELS[task.workload] || task.workload} · {task.mode || "full"}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] ${meta.className}`}>
                            {meta.label}
                          </span>
                          <p className="text-slate-400 mt-0.5">
                            {task.last_sync ? new Date(task.last_sync).toLocaleString() : "—"}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-3">
                <ShieldCheck className="h-4 w-4 text-slate-500" />
                <h2 className="text-sm font-semibold text-slate-700">Assessment findings</h2>
              </div>
              {findings.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No assessment recorded. Run “Assess readiness” from the project bar to check connectivity and
                  permissions for each workload.
                </p>
              ) : (
                <ul className="space-y-2">
                  {findings.map((finding, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs">
                      {finding.ok ? (
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <p className="text-slate-700 font-medium">
                          {WORKLOAD_LABELS[finding.workload] || finding.workload} · {finding.check}
                        </p>
                        <p className="text-slate-500">{finding.detail}</p>
                        {finding.recommendation && <p className="text-slate-400 mt-0.5">{finding.recommendation}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}