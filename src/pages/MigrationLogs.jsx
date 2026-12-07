import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { ClipboardList, Download, RefreshCw, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/shared/PageHeader";
import LogFilters from "@/components/migration/activity/LogFilters";
import LogStats from "@/components/migration/activity/LogStats";
import LogEventTable from "@/components/migration/activity/LogEventTable";
import TaskLogSheet from "@/components/migration/activity/TaskLogSheet";
import { flattenEvents, matchesSearch, formatTime } from "@/components/migration/activity/logUtils";
import { WORKLOAD_LABELS, statusMeta } from "@/components/migration/taskStatus";
import { exportToCSV } from "@/components/shared/exportUtils";

const PAGE_SIZE = 100;
const MAX_RENDERED = 400;
const ALL = "all";

export default function MigrationLogs({ tenants = [] }) {
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(ALL);
  const [workload, setWorkload] = useState(ALL);
  const [status, setStatus] = useState(ALL);
  const [level, setLevel] = useState(ALL);
  const [search, setSearch] = useState("");
  const [tasks, setTasks] = useState([]);
  const [counts, setCounts] = useState({ total: 0, running: 0, failed: 0, needs_review: 0 });
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [openTask, setOpenTask] = useState(null);

  // The sidebar's tenant selector scopes this page like every other one.
  const tenantIds = useMemo(
    () => new Set((tenants || []).map((tenant) => tenant.tenant_id).filter(Boolean)),
    [tenants],
  );

  const scopedProjects = useMemo(() => {
    if (!tenantIds.size) return projects;
    return projects.filter(
      (project) =>
        tenantIds.has(project.source_azure_tenant_id) || tenantIds.has(project.target_azure_tenant_id),
    );
  }, [projects, tenantIds]);

  useEffect(() => {
    base44.entities.MigrationProject.list("-created_date").then((list) => setProjects(list || []));
  }, []);

  useEffect(() => {
    if (projectId !== ALL && !scopedProjects.some((project) => project.id === projectId)) {
      setProjectId(ALL);
    }
  }, [scopedProjects, projectId]);

  const buildQuery = () => {
    const query = {};
    if (projectId !== ALL) {
      query.project_id = projectId;
    } else if (tenantIds.size) {
      const ids = scopedProjects.map((project) => project.id);
      if (!ids.length) return null;
      query.project_id = { $in: ids };
    }
    if (workload !== ALL) query.workload = workload;
    if (status !== ALL) query.status = status;
    return query;
  };

  const load = async (reset = true) => {
    const query = buildQuery();
    if (!query) {
      setTasks([]);
      setCounts({ total: 0, running: 0, failed: 0, needs_review: 0 });
      setLoading(false);
      setHasMore(false);
      return;
    }
    if (reset) setLoading(true);
    else setLoadingMore(true);
    setError("");
    try {
      const page = await base44.entities.MigrationTask.filter(query, {
        sort: "-updated_date",
        limit: PAGE_SIZE,
        ...(reset || !cursor ? {} : { cursor }),
      });
      const items = page.items || [];
      setTasks((previous) => (reset ? items : [...previous, ...items]));
      setCursor(page.next_cursor || null);
      setHasMore(!!page.has_more);

      // Counters describe the project/workload scope, not the status filter.
      const scopeQuery = { ...query };
      delete scopeQuery.status;
      const [total, running, failed, review] = await Promise.all([
        base44.entities.MigrationTask.count(scopeQuery),
        base44.entities.MigrationTask.count({ ...scopeQuery, status: "in_progress" }),
        base44.entities.MigrationTask.count({ ...scopeQuery, status: "failed" }),
        base44.entities.MigrationTask.count({ ...scopeQuery, status: "needs_review" }),
      ]);
      setCounts({ total, running, failed, needs_review: review });
    } catch (e) {
      setError(e.message || "Could not load migration logs.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    setCursor(null);
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, workload, status, scopedProjects]);

  // While anything is running, keep the log stream current.
  useEffect(() => {
    if (!counts.running) return;
    const timer = setInterval(() => load(true), 20000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts.running, projectId, workload, status]);

  const events = useMemo(() => {
    const all = tasks.flatMap((task) => flattenEvents(task));
    const filtered = all
      .filter((event) => level === ALL || event.level === level)
      .filter((event) => matchesSearch(event, search));
    return filtered.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  }, [tasks, level, search]);

  const refresh = () => {
    setCursor(null);
    load(true);
  };

  const exportEvents = () =>
    exportToCSV(
      events.map((event) => ({
        time: formatTime(event.at),
        level: event.level,
        project: event.task?.project_name,
        workload: WORKLOAD_LABELS[event.task?.workload] || event.task?.workload,
        item: event.task?.item_name,
        identifier: event.task?.identifier,
        status: statusMeta(event.task?.status).label,
        step: event.step,
        detail: event.text,
        error: event.error,
      })),
      "migration-logs",
    );

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <PageHeader
        title="Migration logs"
        subtitle="Every recorded step for every migration task, across all projects"
        icon={ClipboardList}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={refresh} disabled={loading} className="gap-2">
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={exportEvents} disabled={!events.length} className="gap-2">
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </div>
        }
      />

      <LogFilters
        projects={scopedProjects}
        projectId={projectId}
        onProject={setProjectId}
        workload={workload}
        onWorkload={setWorkload}
        status={status}
        onStatus={setStatus}
        level={level}
        onLevel={setLevel}
        search={search}
        onSearch={setSearch}
      />

      <LogStats counts={counts} />

      {error && (
        <p role="alert" className="text-sm text-destructive border border-destructive/30 rounded-lg p-3 mb-4">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-semibold text-slate-700">Log stream</h2>
        <span className="text-xs text-slate-400">
          {events.length} entr{events.length === 1 ? "y" : "ies"}
          {events.length > MAX_RENDERED ? ` · showing first ${MAX_RENDERED}` : ""}
        </span>
      </div>

      <LogEventTable events={events.slice(0, MAX_RENDERED)} loading={loading} onOpen={setOpenTask} />

      {hasMore && (
        <div className="flex justify-center mt-4">
          <Button variant="outline" size="sm" onClick={() => load(false)} disabled={loadingMore} className="gap-2">
            {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Load more tasks
          </Button>
        </div>
      )}

      <TaskLogSheet task={openTask} onClose={() => setOpenTask(null)} />
    </div>
  );
}