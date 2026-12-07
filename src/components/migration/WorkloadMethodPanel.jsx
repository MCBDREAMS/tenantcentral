import React, { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { workloadMethodFor } from "./migrationMethods";

const toneClass = {
  emerald: "text-emerald-700",
  amber: "text-amber-700",
  slate: "text-slate-600",
};

function MethodList({ title, items, tone }) {
  return (
    <div>
      <p className={`text-[11px] font-semibold uppercase tracking-wider mb-1.5 ${toneClass[tone]}`}>{title}</p>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item} className="text-xs text-slate-600 leading-snug flex gap-1.5">
            <span className="text-slate-300">•</span>
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function WorkloadMethodPanel({ workload }) {
  const [open, setOpen] = useState(false);
  const method = workloadMethodFor(workload);
  if (!method) return null;

  return (
    <div className="border border-slate-200 rounded-xl bg-slate-50/70 mb-4">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-start gap-2 text-left px-4 py-3"
        aria-expanded={open}
      >
        {open ? <ChevronDown className="h-4 w-4 text-slate-400 mt-0.5" /> : <ChevronRight className="h-4 w-4 text-slate-400 mt-0.5" />}
        <div className="flex-1">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">How this workload moves</p>
          <p className="text-sm text-slate-700 mt-0.5">{method.method}</p>
        </div>
        <span className="text-[11px] text-slate-500 whitespace-nowrap mt-0.5">{open ? "Hide" : "Details"}</span>
      </button>
      {open && (
        <div className="grid gap-5 md:grid-cols-3 px-4 pb-4 pt-1">
          <MethodList title="Copies" items={method.copies} tone="emerald" />
          <MethodList title="Not copied" items={method.notCopied} tone="amber" />
          <MethodList title="Limits & prerequisites" items={method.limits} tone="slate" />
        </div>
      )}
    </div>
  );
}