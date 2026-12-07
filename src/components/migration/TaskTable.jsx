import React, { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, ChevronRight } from "lucide-react";
import { statusMeta } from "./taskStatus";
import { Checkbox } from "@/components/ui/checkbox";
import MigrationTaskActions from "@/components/migration/MigrationTaskActions";

function parseLog(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function Progress({ task }) {
  const total = Number(task.items_total) || 0;
  const done = Number(task.items_migrated) || 0;
  if (!total) return <span className="text-xs text-slate-400">—</span>;
  const pct = Math.min(100, Math.round((done / total) * 100));
  return (
    <div className="flex items-center gap-2 min-w-[110px]">
      <div className="h-1.5 flex-1 bg-slate-100 rounded-full overflow-hidden">
        <div
          className={`h-full ${task.items_failed ? "bg-amber-500" : "bg-emerald-500"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[11px] text-slate-500 whitespace-nowrap">
        {done}/{total}
      </span>
    </div>
  );
}

export default function TaskTable({ tasks = [], emptyMessage = "No migration tasks yet.", loading = false, selected = [], onToggle = null, onToggleAll = null, allSelected = false, busy = "", onStart = null, onDryRun = null }) {
  const [expanded, setExpanded] = useState(null);
  const actionable = !!onStart && !!onDryRun;
  const columns = 6 + (onToggle ? 1 : 0) + (actionable ? 1 : 0);
  const loadedSelected = tasks.filter((task) => selected.includes(task.id) && task.status !== "in_progress").length;
  const headerChecked = allSelected ? true : loadedSelected ? "indeterminate" : false;

  if (loading) return <p role="status" className="p-6 text-sm text-muted-foreground">Loading migration tasks…</p>;
  if (!tasks.length) {
    return (
      <div className="text-center py-10 text-sm text-slate-400 border border-dashed border-slate-200 rounded-xl">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200">
              {onToggle && <th className="px-3 py-2.5 w-10"><Checkbox aria-label="Select all loaded items" title="Select all loaded items" checked={headerChecked} disabled={!!busy} onCheckedChange={onToggleAll} /></th>}
              {["", "Item", ...(actionable ? ["Actions"] : []), "Status", "Progress", "Failed", "Last sync"].map((h) => (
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
            {tasks.map((task) => {
              const meta = statusMeta(task.status);
              const log = parseLog(task.log);
              const isOpen = expanded === task.id;
              return (
                <React.Fragment key={task.id}>
                  <tr className="hover:bg-slate-50/60 align-top">
                    {onToggle && <td className="px-3 py-2.5"><Checkbox checked={selected.includes(task.id)} disabled={!!busy || task.status === "in_progress"} onCheckedChange={() => onToggle(task)} aria-label={`Select ${task.item_name}`} /></td>}
                    <td className="px-2 py-2.5 w-8">
                      <button
                        onClick={() => setExpanded(isOpen ? null : task.id)}
                        className="text-slate-400 hover:text-slate-700"
                        aria-label="Toggle details"
                      >
                        {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 max-w-[280px]">
                      <div className="font-medium text-slate-800 truncate">{task.item_name}</div>
                      <div className="text-[11px] text-slate-400 truncate">{task.identifier || task.phase}</div>
                      {task.detail && <div className="text-[11px] text-muted-foreground mt-1">{task.detail}</div>}
                      {task.error && <div className="text-[11px] text-red-600 mt-0.5 line-clamp-2">{task.error}</div>}
                    </td>
                    {actionable && <td className="px-3 py-2.5 min-w-[180px]"><MigrationTaskActions task={task} busy={busy} onStart={onStart} onDryRun={onDryRun} /></td>}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <Badge variant="outline" className={`${meta.className} text-[11px]`}>
                        {meta.label}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5">
                      <Progress task={task} />
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {task.items_failed ? <span className="text-red-600 font-medium">{task.items_failed}</span> : "0"}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-400 whitespace-nowrap">
                      {task.last_sync ? new Date(task.last_sync).toLocaleString() : "—"}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-slate-50/70">
                      <td colSpan={columns} className="px-4 py-3">
                        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-2">
                          Step log
                        </div>
                        {log.length === 0 ? (
                          <p className="text-xs text-slate-400">No steps recorded yet.</p>
                        ) : (
                          <ul className="space-y-1">
                            {log.map((entry, i) => (
                              <li key={i} className="text-xs text-slate-600 flex flex-wrap gap-x-2">
                                <span className="text-slate-400">{entry.at ? new Date(entry.at).toLocaleTimeString() : ""}</span>
                                {entry.step && <span className="font-medium text-slate-700">{entry.step}</span>}
                                <span>{entry.result || entry.error || ""}</span>
                                {entry.error && entry.result && (
                                  <span className="text-red-600">{entry.error}</span>
                                )}
                                {entry.temp_password && (
                                  <span className="font-mono text-[11px] bg-amber-50 border border-amber-200 rounded px-1">
                                    temp password: {entry.temp_password}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}