import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Search, RefreshCw, Play, Loader2, ArrowRightLeft, CheckCircle2, AlertCircle } from "lucide-react";
import PageHeader from "@/components/shared/PageHeader";
import ProjectBar from "./ProjectBar";
import TaskTable from "./TaskTable";
import PowerShellPanel from "./PowerShellPanel";
import { statusMeta } from "./taskStatus";
import useMigrationProject from "@/hooks/useMigrationProject";

const MAX_ROUNDS = 8;

export default function WorkloadWorkspace({
  workload,
  title,
  subtitle,
  icon,
  note,
  tenants = [],
  hideHeader = false,
  batchToggle,
}) {
  const { projects, project, projectId, select, loading, reload } = useMigrationProject();
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [forceBatch, setForceBatch] = useState(false);

  // The task records are the single source of truth: discovered items, their
  // status and their detail all come back from the project, so another device
  // shows exactly the same workspace.
  const loadTasks = async (resetSelection = false) => {
    if (!projectId) {
      setTasks([]);
      setItems([]);
      return;
    }
    const page = await base44.entities.MigrationTask.filter(
      { project_id: projectId, workload },
      { sort: "-created_date", limit: 200 },
    );
    const list = page.items || [];
    setTasks(list);
    setItems(
      list.map((t) => ({
        source_id: t.source_id,
        name: t.item_name,
        identifier: t.identifier,
        detail: t.detail || "",
      })),
    );
    if (resetSelection) {
      setSelected(list.filter((t) => t.status === "pending" || t.status === "failed").map((t) => t.source_id));
    }
  };

  useEffect(() => {
    setItems([]);
    setSelected([]);
    setMessage("");
    setError("");
    loadTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, workload]);

  const taskBySource = useMemo(() => {
    const map = new Map();
    tasks.forEach((t) => map.set(t.source_id, t));
    return map;
  }, [tasks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        String(i.name || "").toLowerCase().includes(q) ||
        String(i.identifier || "").toLowerCase().includes(q),
    );
  }, [items, search]);

  const stats = useMemo(() => {
    const done = tasks.filter((t) => t.status === "completed").length;
    const failed = tasks.filter((t) => t.status === "failed" || t.status === "needs_review").length;
    const migratedItems = tasks.reduce((sum, t) => sum + (Number(t.items_migrated) || 0), 0);
    return { done, failed, migratedItems, total: tasks.length };
  }, [tasks]);

  const discover = async () => {
    if (!projectId) return;
    setBusy("discover");
    setError("");
    setMessage("");
    try {
      const res = await base44.functions.invoke("migrationEngine", {
        action: "discover",
        project_id: projectId,
        workload,
      });
      if (res.data?.error) throw new Error(res.data.error);
      const list = res.data?.items || [];
      await loadTasks(true);
      setMessage(`${list.length} item(s) discovered in the source tenant.`);
    } catch (e) {
      setError(e.message || "Discovery failed.");
    } finally {
      setBusy("");
    }
  };

  const migrateSelected = async () => {
    if (!projectId || selected.length === 0) return;
    setBusy("run");
    setError("");
    setMessage("");
    let queue = items
      .filter((i) => selected.includes(i.source_id))
      .map((i) => ({ source_id: i.source_id, name: i.name, identifier: i.identifier }));

    let rounds = 0;
    try {
      while (queue.length && rounds < MAX_ROUNDS) {
        const res = await base44.functions.invoke("migrationEngine", {
          action: "run",
          project_id: projectId,
          workload,
          items: queue,
          force_batch: forceBatch,
        });
        if (res.data?.error) throw new Error(res.data.error);
        queue = res.data?.remaining || [];
        rounds++;
        await loadTasks();
        reload();
      }
      setMessage(
        queue.length
          ? `${queue.length} item(s) still queued — press Migrate again to continue the batch.`
          : "Selected items processed. Expand a row to see its step log.",
      );
    } catch (e) {
      setError(e.message || "Migration run failed.");
    } finally {
      setBusy("");
      await loadTasks();
    }
  };

  const incrementalSync = async () => {
    if (!projectId) return;
    setBusy("sync");
    setError("");
    setMessage("");
    try {
      const first = await base44.functions.invoke("migrationEngine", {
        action: "sync",
        project_id: projectId,
        workload,
      });
      if (first.data?.error) throw new Error(first.data.error);
      let remaining = first.data?.remaining || [];
      let rounds = 1;
      while (remaining.length && rounds < MAX_ROUNDS) {
        const next = await base44.functions.invoke("migrationEngine", {
          action: "run",
          project_id: projectId,
          workload,
          items: remaining,
          incremental: true,
        });
        if (next.data?.error) throw new Error(next.data.error);
        remaining = next.data?.remaining || [];
        rounds++;
        await loadTasks();
      }
      setMessage(
        first.data?.processed?.length
          ? "Incremental sync complete — only changes since the last run were copied."
          : "Nothing to sync yet. Run a full migration first.",
      );
    } catch (e) {
      setError(e.message || "Incremental sync failed.");
    } finally {
      setBusy("");
      await loadTasks();
      reload();
    }
  };

  const toggle = (id) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allFilteredSelected = filtered.length > 0 && filtered.every((i) => selected.includes(i.source_id));

  const toggleAll = () => {
    if (allFilteredSelected) {
      setSelected((prev) => prev.filter((id) => !filtered.some((i) => i.source_id === id)));
    } else {
      setSelected((prev) => [...new Set([...prev, ...filtered.map((i) => i.source_id)])]);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {!hideHeader && <PageHeader title={title} subtitle={subtitle} icon={icon} />}

      <ProjectBar
        projects={projects}
        project={project}
        select={select}
        tenants={tenants}
        onChanged={reload}
      />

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
              { label: "Discovered", value: items.length },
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

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
            <Button variant="outline" size="sm" onClick={discover} disabled={!!busy} className="gap-2">
              {busy === "discover" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Discover from source
            </Button>
            <Button size="sm" onClick={migrateSelected} disabled={!!busy || selected.length === 0} className="gap-2">
              {busy === "run" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Migrate selected ({selected.length})
            </Button>
            <Button variant="outline" size="sm" onClick={incrementalSync} disabled={!!busy || stats.done === 0} className="gap-2">
              {busy === "sync" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="h-3.5 w-3.5" />}
              Incremental sync
            </Button>
            <div className="relative sm:ml-auto w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search items…"
                className="pl-9 h-9"
              />
            </div>
          </div>

          {message && (
            <div className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3 mb-4">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{message}</span>
            </div>
          )}
          {error && (
            <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3 mb-4">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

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

          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white mb-6">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    <th className="w-10 px-3 py-2.5">
                      <Checkbox checked={allFilteredSelected} onCheckedChange={toggleAll} aria-label="Select all" />
                    </th>
                    {["Item", "Identifier", "Detail", "Status"].map((h) => (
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
                  {items.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-400">
                        No items discovered yet. Press “Discover from source”.
                      </td>
                    </tr>
                  )}
                  {filtered.map((item) => {
                    const task = taskBySource.get(item.source_id);
                    const meta = task ? statusMeta(task.status) : null;
                    return (
                      <tr key={item.source_id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2.5">
                          <Checkbox
                            checked={selected.includes(item.source_id)}
                            onCheckedChange={() => toggle(item.source_id)}
                            aria-label={`Select ${item.name}`}
                          />
                        </td>
                        <td className="px-3 py-2.5 font-medium text-slate-800 max-w-[240px] truncate">{item.name}</td>
                        <td className="px-3 py-2.5 text-slate-500 max-w-[260px] truncate">{item.identifier || "—"}</td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-500 max-w-[240px] truncate">{item.detail || "—"}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {meta ? (
                            <Badge variant="outline" className={`${meta.className} text-[11px]`}>
                              {meta.label}
                            </Badge>
                          ) : (
                            <span className="text-[11px] text-slate-300">not migrated</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-slate-700">Migration tasks</h2>
            <span className="text-xs text-slate-400">{stats.total} task(s) in this project</span>
          </div>
          <TaskTable tasks={tasks} />

          <PowerShellPanel projectId={projectId} workload={workload} />
        </>
      )}
    </div>
  );
}