import React from "react";
import { AlertTriangle, ChevronRight, FlaskConical } from "lucide-react";

const STATUS_STYLE = {
  running: "bg-primary/10 text-primary border-primary/30",
  paused: "bg-amber-50 text-amber-700 border-amber-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-destructive/10 text-destructive border-destructive/30",
  planned: "bg-muted text-muted-foreground border-border",
};

const DRY_STYLE = {
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-destructive/10 text-destructive border-destructive/30",
  running: "bg-primary/10 text-primary border-primary/30",
};

const fmt = (ts) => (ts ? new Date(ts).toLocaleString() : "—");

export default function MigrationRunHistory({ batches, onSelect }) {
  return (
    <div className="border rounded-lg overflow-hidden">
      <div className="hidden md:grid grid-cols-12 gap-3 px-3 py-2 bg-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <div className="col-span-4">Run</div>
        <div className="col-span-3">Source → Target</div>
        <div className="col-span-2">Status / progress</div>
        <div className="col-span-2">Timestamps</div>
        <div className="col-span-1 text-right">Dry run</div>
      </div>
      <div className="divide-y">
        {batches.map((b) => {
          const p = b.progress || {};
          const total = p.total || 0;
          const finished = (p.succeeded || 0) + (p.failed || 0) + (p.skipped || 0);
          const pct = total ? Math.round((finished / total) * 100) : 0;
          return (
            <button
              key={b.id}
              onClick={() => onSelect(b)}
              className="w-full text-left px-3 py-2.5 hover:bg-muted/50 grid grid-cols-1 md:grid-cols-12 gap-x-3 gap-y-1.5 items-start"
            >
              <div className="md:col-span-4 min-w-0">
                <div className="text-sm font-medium truncate flex items-center gap-1.5">
                  <span className="truncate">{b.name || "Migration batch"}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 md:hidden" />
                </div>
                <div className="text-[11px] font-mono text-muted-foreground truncate" title={b.id}>{b.id}</div>
                <div className="text-[11px] text-muted-foreground truncate">
                  {b.source_kind === "onprem" ? "On-prem source" : "Microsoft 365 source"}
                  {b.workloads ? ` · ${b.workloads}` : ""}
                  {b.created_by ? ` · ${b.created_by}` : ""}
                </div>
              </div>

              <div className="md:col-span-3 min-w-0 text-xs">
                <div className="truncate" title={b.source_azure_tenant_id || b.source_tenant_name}>
                  {b.source_tenant_name || b.source_azure_tenant_id || "on-premises"}
                </div>
                <div className="truncate text-muted-foreground" title={b.target_azure_tenant_id}>
                  → {b.target_tenant_name || b.target_azure_tenant_id || "—"}
                </div>
              </div>

              <div className="md:col-span-2 min-w-0">
                <span className={`inline-block text-[11px] px-2 py-0.5 rounded-full border capitalize ${STATUS_STYLE[b.status] || STATUS_STYLE.planned}`}>
                  {b.status || "planned"}
                </span>
                <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                  <span>{finished}/{total}</span>
                  <span>{pct}%</span>
                </div>
                <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                </div>
                {p.failed > 0 && <div className="text-[11px] text-destructive mt-0.5">{p.failed} failed</div>}
              </div>

              <div className="md:col-span-2 min-w-0 text-[11px] text-muted-foreground space-y-0.5">
                <div className="truncate">Created {fmt(b.created_date)}</div>
                <div className="truncate">Last pass {fmt(b.last_run_at)}</div>
                <div className="truncate">Updated {fmt(b.updated_date)}</div>
              </div>

              <div className="md:col-span-1 md:text-right">
                {b.dry_run ? (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border capitalize ${DRY_STYLE[b.dry_run.status] || STATUS_STYLE.planned}`}
                    title={b.dry_run.error || (b.dry_run.at ? fmt(b.dry_run.at) : "")}
                  >
                    <FlaskConical className="h-3 w-3" />
                    {b.dry_run.status}
                  </span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">not run</span>
                )}
              </div>

              {(b.error || b.dry_run?.error) && (
                <div className="md:col-span-12 flex items-start gap-1.5 text-[11px] text-destructive min-w-0">
                  <AlertTriangle className="h-3.5 w-3.5 mt-px shrink-0" />
                  <span className="break-words">{b.error || b.dry_run?.error}</span>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}