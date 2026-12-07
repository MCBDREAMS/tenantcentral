import React from "react";
import { ClipboardList, Loader2, AlertCircle, AlertTriangle } from "lucide-react";

const TILES = [
  { key: "total", label: "Tasks in scope", icon: ClipboardList, className: "text-slate-700" },
  { key: "running", label: "Running now", icon: Loader2, className: "text-blue-700" },
  { key: "failed", label: "Failed", icon: AlertCircle, className: "text-red-600" },
  { key: "needs_review", label: "Needs review", icon: AlertTriangle, className: "text-amber-700" },
];

export default function LogStats({ counts = {} }) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
      {TILES.map((tile) => (
        <div key={tile.key} className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            <tile.icon className={`h-3.5 w-3.5 ${tile.className}`} />
            {tile.label}
          </div>
          <p className={`text-2xl font-semibold mt-1 ${tile.className}`}>{counts[tile.key] ?? 0}</p>
        </div>
      ))}
    </div>
  );
}