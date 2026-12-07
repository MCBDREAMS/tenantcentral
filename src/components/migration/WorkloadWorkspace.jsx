import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import PageHeader from "@/components/shared/PageHeader";
import ProjectBar from "@/components/migration/ProjectBar";
import TaskTable from "@/components/migration/TaskTable";
import SelectionToolbar from "@/components/migration/SelectionToolbar";
import WorkloadMethodPanel from "@/components/migration/WorkloadMethodPanel";
import PowerShellPanel from "@/components/migration/PowerShellPanel";
import TenantConsentPanel from "@/components/migration/TenantConsentPanel";
import WorkloadControls from "@/components/migration/WorkloadControls";
import MigrationDryRunReport from "@/components/migration/MigrationDryRunReport";
import MigrationStartDialog from "@/components/migration/MigrationStartDialog";
import UserPrerequisitePanel from "@/components/migration/UserPrerequisitePanel";
import useMigrationProject from "@/hooks/useMigrationProject";
import useMigrationTasks from "@/hooks/useMigrationTasks";
import useMigrationExecution from "@/hooks/useMigrationExecution";

const MAX_ROUNDS = 8;

export default function WorkloadWorkspace({ workload, title, subtitle, icon, note, tenants = [], hideHeader = false, batchToggle }) {
  const { projects, project, projectId, select, loading, reload } = useMigrationProject();
  const [selected, setSelected] = useState([]);
  const [operation, setOperation] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [forceBatch, setForceBatch] = useState(false);
  const [startTasks, setStartTasks] = useState(null);
  const data = useMigrationTasks(projectId, workload, search);
  const execution = useMigrationExecution({ project, workload, forceBatch, onChanged: async () => { await data.refresh(); await reload(); } });
  const busy = operation || execution.busy;
  const { tasks, stats } = data;
  const selectedTasks = selected.map((task) => tasks.find((current) => current.id === task.id) || task);
  const runnable = selectedTasks.filter((task) => !["completed", "in_progress"].includes(task.status));

  useEffect(() => {
    setSelected([]); setStartTasks(null); setSearch(""); setError(""); setMessage("");
  }, [projectId, workload]);

  const toggle = (task) => setSelected((current) => current.some((item) => item.id === task.id) ? current.filter((item) => item.id !== task.id) : [...current, task]);
  const selectable = tasks.filter((task) => task.status !== "in_progress");
  const allSelected = selectable.length > 0 && selectable.every((task) => selected.some((item) => item.id === task.id));
  const toggleAll = () => setSelected((current) => allSelected
    ? current.filter((item) => !selectable.some((task) => task.id === item.id))
    : [...current, ...selectable.filter((task) => !current.some((item) => item.id === task.id))]);

  // Selects every item in the workload (or every search match), not just the loaded page.
  const selectAll = async () => {
    setOperation("select"); setError(""); setMessage("");
    try {
      const all = await data.fetchAll();
      const items = all.filter((task) => task.status !== "in_progress");
      setSelected(items);
      setMessage(`${items.length} item(s) selected${search.trim() ? " matching your search" : ""}.`);
    } catch (e) { setError(e.response?.data?.error || e.message); }
    finally { setOperation(""); }
  };
  const clearSelection = () => { setSelected([]); setMessage(""); };

  const perform = (action, queue) => { setMessage(""); setError(""); execution.execute(action, queue); };
  const discover = async () => {
    execution.clear();
    setOperation("discover"); setError(""); setMessage("");
    try {
      const res = await base44.functions.invoke("migrationEngine", { action: "discover", project_id: projectId, workload });
      if (res.data?.error) throw new Error(res.data.error);
      await data.refresh();
      setSelected([]);
      setMessage(`${res.data?.items?.length || 0} item(s) discovered. Select items or use the row controls.`);
    } catch (e) { setError(e.response?.data?.error || e.message); }
    finally { setOperation(""); }
  };

  const incrementalSync = async () => {
    execution.clear();
    setOperation("sync"); setError(""); setMessage("");
    try {
      let queue = [];
      let processed = 0;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const res = await base44.functions.invoke("migrationEngine", { action: round ? "run" : "sync", project_id: projectId, workload, ...(round ? { items: queue, incremental: true } : {}) });
        if (res.data?.error) throw new Error(res.data.error);
        processed += res.data?.processed?.length || 0;
        queue = res.data?.remaining || [];
        await data.refresh();
        if (!queue.length) break;
      }
      setMessage(queue.length ? `${queue.length} item(s) remain. Run incremental sync again to continue.` : processed ? "Incremental run finished. Check each task's status and step log for its result." : "Nothing to sync yet. Run a full migration first.");
      await reload();
    } catch (e) { setError(e.response?.data?.error || e.message); }
    finally { setOperation(""); }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {!hideHeader && <PageHeader title={title} subtitle={subtitle} icon={icon} />}

      <WorkloadMethodPanel workload={workload} />

      <ProjectBar
        projects={projects}
        project={project}
        select={select}
        tenants={tenants}
        onChanged={reload}
      />
      <TenantConsentPanel key={projectId || "none"} project={project} onChanged={reload} />

      {!loading && !project && (
        <div className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-4">
          Create a migration project above to start. A project binds the source and target tenants used for
          discovery and for every copy operation.
        </div>
      )}

      {project && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
            {[
              { label: "Discovered", value: stats.total },
              { label: "Completed items", value: stats.done },
              { label: "Objects copied", value: stats.migratedItems },
              { label: "Needs attention", value: stats.failed },
            ].map((kpi) => (
              <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xl font-bold text-slate-800 leading-tight">{kpi.value}</p>
                <p className="text-xs text-slate-500">{kpi.label}</p>
              </div>
            ))}
          </div>

          {workload === "aad_group" && (
            <UserPrerequisitePanel
              projectId={projectId}
              groupTasks={runnable}
              busy={busy}
              onChanged={async () => { await data.refresh(); await reload(); }}
            />
          )}

          <WorkloadControls busy={busy} selected={selectedTasks.length} runnable={runnable.length} done={stats.done}
            search={search} setSearch={setSearch} discover={discover} start={() => setStartTasks(runnable)}
            dryRun={() => perform("dry_run", selectedTasks)} sync={incrementalSync} />
          {(message || execution.message) && <p role="status" className="text-sm text-foreground bg-muted rounded-lg p-3 mb-4">{execution.message || message}</p>}
          {(error || execution.error || data.error) && <p role="alert" className="text-sm text-destructive border border-destructive/30 rounded-lg p-3 mb-4">{error || execution.error || data.error?.message}</p>}
          <MigrationDryRunReport report={execution.report} />
          {note && <p className="text-xs text-slate-500 mb-3">{note}</p>}

          {batchToggle && (
            <label className="flex items-start gap-2.5 text-xs text-slate-600 bg-amber-50/60 border border-amber-200 rounded-lg p-3 mb-4 cursor-pointer">
              <Checkbox
                checked={forceBatch}
                onCheckedChange={setForceBatch}
                className="mt-0.5"
                aria-label={batchToggle.label}
              />
              <span>
                <span className="font-medium text-slate-800">{batchToggle.label}</span>{" "}
                {batchToggle.description}
              </span>
            </label>
          )}

          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-foreground">Migration tasks</h2>
            <span className="text-xs text-muted-foreground">{tasks.length} shown · {stats.total} total</span>
          </div>
          <SelectionToolbar
            selectedCount={selectedTasks.length}
            total={stats.total}
            filtering={!!search.trim()}
            busy={busy}
            onSelectAll={selectAll}
            onClear={clearSelection}
          />
          <TaskTable tasks={tasks} loading={data.loading} emptyMessage={search ? "No items match this search." : "No items discovered yet. Use Discover from source."}
            selected={selected.map((task) => task.id)} onToggle={toggle} onToggleAll={toggleAll} allSelected={allSelected}
            busy={busy} onStart={(task) => setStartTasks([task])} onDryRun={(task) => perform("dry_run", [task])} />
          {data.hasMore && <Button variant="outline" className="mt-3" onClick={() => data.loadMore()} disabled={data.loadingMore || !!busy}>{data.loadingMore ? "Loading…" : "Load more tasks"}</Button>}
          <MigrationStartDialog tasks={startTasks} project={project} onClose={() => setStartTasks(null)} onConfirm={() => { const queue = startTasks; setStartTasks(null); perform("run", queue); }} />
          <PowerShellPanel key={`${projectId}-${workload}`} projectId={projectId} workload={workload} />
        </>
      )}
    </div>
  );
}