import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Loader2, Play, Users } from "lucide-react";

const MAX_ROUNDS = 12;

// Groups can only map their members to accounts that already exist in the target
// tenant (matched by UPN). This panel migrates users first — all of them or a
// chosen subset — and can chain straight into the selected groups.
export default function UserPrerequisitePanel({ projectId, groupTasks = [], busy: parentBusy, onChanged }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState("");
  const [running, setRunning] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const page = await base44.entities.MigrationTask.filter(
        { project_id: projectId, workload: "aad_user" },
        { sort: "item_name", limit: 500 },
      );
      const items = page.items || [];
      setUsers(items);
      setSelected(items.filter((user) => user.status !== "completed").map((user) => user.id));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setMessage("");
    setError("");
    setSelected([]);
    load();
  }, [projectId]);

  const pending = users.filter((user) => user.status !== "completed");
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query
      ? users.filter((user) => `${user.item_name} ${user.identifier}`.toLowerCase().includes(query))
      : users;
  }, [users, search]);

  const allPendingSelected = pending.length > 0 && pending.every((user) => selected.includes(user.id));
  const toggle = (id) => setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const toggleAll = () => setSelected((current) => allPendingSelected
    ? current.filter((id) => !pending.some((user) => user.id === id))
    : [...new Set([...current, ...pending.map((user) => user.id)])]);

  const chosen = users.filter((user) => selected.includes(user.id) && user.status !== "completed");
  const groups = groupTasks.filter((task) => task.status !== "completed");

  const runBatch = async (workload, tasks) => {
    let queue = tasks.map((task) => ({ source_id: task.source_id, name: task.item_name, identifier: task.identifier }));
    const processed = [];
    for (let round = 0; queue.length && round < MAX_ROUNDS; round++) {
      const res = await base44.functions.invoke("migrationEngine", {
        action: "run",
        project_id: projectId,
        workload,
        items: queue,
      });
      if (res.data?.error) throw new Error(res.data.error);
      processed.push(...(res.data?.processed || []));
      queue = res.data?.remaining || [];
      await onChanged?.();
    }
    return { processed, remaining: queue.length };
  };

  const run = async (withGroups) => {
    if (!chosen.length) {
      setError("Select at least one user to migrate first.");
      return;
    }
    if (withGroups && !groups.length) {
      setError("Select at least one group in the task list below.");
      return;
    }
    setRunning(withGroups ? "both" : "users");
    setError("");
    setMessage("");
    try {
      const userRun = await runBatch("aad_user", chosen);
      let summary = `${userRun.processed.filter((task) => task.status === "completed").length} of ${chosen.length} user(s) migrated${userRun.remaining ? ` (${userRun.remaining} still queued)` : ""}.`;
      if (withGroups) {
        const groupRun = await runBatch("aad_group", groups);
        summary += ` ${groupRun.processed.filter((task) => task.status === "completed").length} of ${groups.length} group(s) migrated.`;
      }
      setMessage(summary);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setRunning("");
    }
  };

  if (!projectId) return null;

  return (
    <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
      <div className="flex items-start gap-2">
        <Users className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
        <div>
          <h3 className="text-sm font-semibold text-slate-800">Step 1 — migrate users before groups</h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Group members are matched to accounts already in the target tenant by UPN. Select all users or
            specific users, migrate them here, then the groups map their memberships.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />Loading discovered users…
        </p>
      ) : !users.length ? (
        <p className="mt-3 text-xs text-slate-600">
          No users discovered yet. Open the Users tab, run Discover from source, then return here.
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <Checkbox checked={allPendingSelected} onCheckedChange={toggleAll} aria-label="Select all users" />
              Select all users ({pending.length} pending)
            </label>
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search users…"
              aria-label="Search users"
              className="h-8 w-full bg-white sm:w-56"
            />
            <span className="text-xs text-slate-500">{selected.length} selected</span>
          </div>

          <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-amber-200 bg-white divide-y divide-slate-100">
            {visible.map((user) => (
              <label key={user.id} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs hover:bg-slate-50">
                <Checkbox
                  checked={selected.includes(user.id)}
                  onCheckedChange={() => toggle(user.id)}
                  disabled={user.status === "completed"}
                  aria-label={`Select ${user.item_name}`}
                />
                <span className="truncate font-medium text-slate-800">{user.item_name}</span>
                <span className="truncate text-slate-500">{user.identifier}</span>
                <span className={`ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${user.status === "completed" ? "bg-emerald-100 text-emerald-700" : user.status === "failed" ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600"}`}>
                  {user.status}
                </span>
              </label>
            ))}
            {!visible.length && <p className="px-3 py-3 text-xs text-slate-500">No users match this search.</p>}
          </div>
        </>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => run(false)} disabled={!!running || !!parentBusy || !chosen.length}>
          {running === "users" ? <Loader2 className="animate-spin" /> : <Play />}Migrate selected users ({chosen.length})
        </Button>
        <Button variant="outline" size="sm" onClick={() => run(true)} disabled={!!running || !!parentBusy || !chosen.length || !groups.length}>
          {running === "both" ? <Loader2 className="animate-spin" /> : <Play />}Migrate users, then {groups.length} group(s)
        </Button>
      </div>

      {message && <p role="status" className="mt-2 text-xs text-emerald-700">{message}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
    </section>
  );
}