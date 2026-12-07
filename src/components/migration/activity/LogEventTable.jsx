import React from "react";
import { Badge } from "@/components/ui/badge";
import { LEVEL_META, formatTime } from "./logUtils";
import { WORKLOAD_LABELS } from "@/components/migration/taskStatus";

export default function LogEventTable({ events = [], loading = false, onOpen = () => {} }) {
  if (loading) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">Loading migration logs…</p>;
  }

  if (!events.length) {
    return (
      <div className="text-center py-10 text-sm text-slate-400 border border-dashed border-slate-200 rounded-xl">
        No log entries match these filters yet. Run a migration or discovery to start recording steps.
      </div>
    );
  }

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200">
              {["Time", "Level", "Project", "Workload", "Item", "Step", "Detail"].map((heading) => (
                <th
                  key={heading}
                  className="text-left px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 whitespace-nowrap"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {events.map((event) => {
              const meta = LEVEL_META[event.level] || LEVEL_META.info;
              return (
                <tr
                  key={event.key}
                  className="hover:bg-slate-50/70 cursor-pointer align-top"
                  onClick={() => onOpen(event.task)}
                >
                  <td className="px-3 py-2 text-[11px] text-slate-500 whitespace-nowrap">
                    {formatTime(event.at)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Badge variant="outline" className={`${meta.className} text-[10px]`}>
                      {meta.label}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600 max-w-[160px] truncate">
                    {event.task?.project_name || "—"}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">
                    {WORKLOAD_LABELS[event.task?.workload] || event.task?.workload || "—"}
                  </td>
                  <td className="px-3 py-2 max-w-[200px]">
                    <div className="font-medium text-slate-800 truncate">{event.task?.item_name || "—"}</div>
                    <div className="text-[11px] text-slate-400 truncate">{event.task?.identifier || ""}</div>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-700 whitespace-nowrap">{event.step}</td>
                  <td className="px-3 py-2 text-xs text-slate-600 max-w-[420px]">
                    <div className="line-clamp-2" title={[event.text, event.error].filter(Boolean).join(" — ")}>
                      {event.text || event.error || "—"}
                    </div>
                    {event.text && event.error && (
                      <div className="text-red-600 line-clamp-2 mt-0.5">{event.error}</div>
                    )}
                    {event.temp_password && (
                      <span className="inline-block mt-1 font-mono text-[10px] bg-amber-50 border border-amber-200 rounded px-1">
                        temp password: {event.temp_password}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}