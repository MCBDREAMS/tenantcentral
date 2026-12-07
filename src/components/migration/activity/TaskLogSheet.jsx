import React from "react";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { WORKLOAD_LABELS, statusMeta } from "@/components/migration/taskStatus";
import { parseLog, formatTime, formatBytes, LEVEL_META } from "./logUtils";

function Field({ label, value }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">{label}</p>
      <p className="text-xs text-slate-700 break-words">{value || "—"}</p>
    </div>
  );
}

export default function TaskLogSheet({ task, onClose }) {
  const meta = task ? statusMeta(task.status) : null;
  const entries = task ? parseLog(task.log) : [];
  const total = Number(task?.items_total) || 0;
  const migrated = Number(task?.items_migrated) || 0;
  const pct = total ? Math.min(100, Math.round((migrated / total) * 100)) : 0;

  return (
    <Sheet open={!!task} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
        {task && (
          <>
            <SheetHeader className="pr-8">
              <SheetTitle className="text-base break-words">{task.item_name}</SheetTitle>
              <SheetDescription className="text-xs break-words">
                {WORKLOAD_LABELS[task.workload] || task.workload} · {task.project_name || "Project"}
                {task.identifier ? ` · ${task.identifier}` : ""}
              </SheetDescription>
            </SheetHeader>

            <div className="mt-4 flex items-center gap-2">
              <Badge variant="outline" className={`${meta.className} text-[11px]`}>
                {meta.label}
              </Badge>
              <span className="text-[11px] text-slate-500">{task.mode || "full"} mode</span>
              {task.phase && <span className="text-[11px] text-slate-400">· {task.phase}</span>}
            </div>

            {total > 0 && (
              <div className="mt-3 flex items-center gap-2">
                <div className="h-1.5 flex-1 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${task.items_failed ? "bg-amber-500" : "bg-emerald-500"}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="text-[11px] text-slate-500 whitespace-nowrap">
                  {migrated}/{total} objects · {task.items_failed || 0} failed
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 mt-4 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <Field label="Started" value={formatTime(task.started_at)} />
              <Field label="Completed" value={formatTime(task.completed_at)} />
              <Field label="Last sync" value={formatTime(task.last_sync)} />
              <Field label="Data copied" value={formatBytes(task.bytes_migrated)} />
              <Field label="Source id" value={task.source_id} />
              <Field label="Target id" value={task.target_id} />
            </div>

            {task.error && (
              <div className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3 break-words">
                {task.error}
              </div>
            )}

            <div className="mt-5">
              <h3 className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-2">
                Step log · {entries.length} entr{entries.length === 1 ? "y" : "ies"}
              </h3>
              {entries.length === 0 ? (
                <p className="text-xs text-slate-400">No steps recorded for this task yet.</p>
              ) : (
                <ul className="space-y-2">
                  {entries.map((entry, index) => {
                    const level = entry.error ? "error" : "info";
                    const levelMeta = LEVEL_META[level];
                    return (
                      <li key={index} className="border-l-2 border-slate-200 pl-3 py-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] text-slate-400">{formatTime(entry.at)}</span>
                          <span className="text-xs font-medium text-slate-700">{entry.step || "step"}</span>
                          {entry.error && (
                            <Badge variant="outline" className={`${levelMeta.className} text-[10px]`}>
                              {levelMeta.label}
                            </Badge>
                          )}
                        </div>
                        {(entry.result || entry.error) && (
                          <p className="text-xs text-slate-600 mt-0.5 break-words">
                            {entry.result || entry.error}
                          </p>
                        )}
                        {entry.result && entry.error && (
                          <p className="text-xs text-red-600 mt-0.5 break-words">{entry.error}</p>
                        )}
                        {entry.temp_password && (
                          <p className="mt-1 font-mono text-[11px] bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 inline-block">
                            temp password: {entry.temp_password}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}