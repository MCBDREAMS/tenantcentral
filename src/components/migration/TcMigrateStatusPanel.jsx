import React, { useEffect, useState } from "react";
import { Activity, AlertTriangle, Loader2, RefreshCw, Radio, X } from "lucide-react";
import { fetchMigrationStatus } from "@/lib/migrationStatusClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const POLL_MS = 4000;

const STATUS_STYLE = {
  running: "bg-primary/10 text-primary border-primary/30",
  queued: "bg-muted text-muted-foreground border-border",
  pending: "bg-muted text-muted-foreground border-border",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-destructive/10 text-destructive border-destructive/30",
  rollback: "bg-amber-50 text-amber-700 border-amber-200",
  rolledback: "bg-amber-50 text-amber-700 border-amber-200",
};

// The proxy propagates the upstream status code, so each failure mode gets its
// own instruction instead of a generic "something went wrong".
function describeError(err) {
  const status = err?.response?.status;
  const body = err?.response?.data || {};
  const detail = body.detail || body.error || err?.message || "Request failed";
  if (status === 404) return "Run not found — check the run ID, or clear it to show the latest run.";
  if (status === 401) return "The migration status host rejected the bearer token. Update TC_STATUS_API_TOKEN in Secrets.";
  if (status === 403) return "You are not allowed to read the migration status — sign in as an app user.";
  if (status === 500) return detail;
  if (status === 502) return `${detail}${body.host ? ` (host ${body.host})` : ""}`;
  if (status === 504) return detail;
  return detail;
}

function Kpi({ label, value, tone = "" }) {
  return (
    <div className="border rounded-lg px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-sm font-semibold truncate ${tone}`} title={String(value ?? "—")}>{value ?? "—"}</div>
    </div>
  );
}

export default function TcMigrateStatusPanel({ sourceTenant, targetTenant }) {
  const [runId, setRunId] = useState("");
  const [appliedRunId, setAppliedRunId] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(true);
  const [nonce, setNonce] = useState(0);
  const [lastPoll, setLastPoll] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let timer;
    const load = async () => {
      setLoading(true);
      try {
        const payload = await fetchMigrationStatus(appliedRunId);
        if (cancelled) return;
        setData(payload);
        setError("");
        setLastPoll(new Date());
      } catch (e) {
        if (cancelled) return;
        setError(describeError(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
      if (live) timer = setTimeout(load, POLL_MS);
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [appliedRunId, live, nonce]);

  const pct = typeof data?.percentComplete === "number" ? Math.max(0, Math.min(100, data.percentComplete)) : null;
  const copied = data?.itemsCopied;
  const totalItems = data?.itemsTotal;
  const statusKey = String(data?.status || "").toLowerCase();
  const errors = Array.isArray(data?.errors) ? data.errors : [];

  return (
    <div className="bg-card border rounded-xl p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h3 className="font-medium flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            EWS / tc-migrate status
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Live progress from the external <code>tc-migrate serve-status</code> host
            {lastPoll ? ` · updated ${lastPoll.toLocaleTimeString()}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          {data?.status && (
            <span className={`text-xs px-2 py-0.5 rounded-full border capitalize whitespace-nowrap ${STATUS_STYLE[statusKey] || STATUS_STYLE.pending}`}>
              {data.status}
            </span>
          )}
          <Button size="sm" variant={live ? "secondary" : "outline"} onClick={() => setLive((v) => !v)}>
            <Radio className={`h-3.5 w-3.5 mr-1.5 ${live ? "text-emerald-600" : ""}`} />
            {live ? "Live" : "Paused"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setNonce((n) => n + 1)}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex items-end gap-2 flex-wrap">
        <div className="flex-1 min-w-[220px]">
          <Label className="text-xs">Run ID (leave empty for the latest run)</Label>
          <Input
            className="mt-1 h-9 font-mono text-xs"
            value={runId}
            onChange={(e) => setRunId(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") setAppliedRunId(runId.trim()); }}
            placeholder="70137aa7-e70b-43ba-9f22-7b31921de554"
          />
        </div>
        <Button size="sm" onClick={() => setAppliedRunId(runId.trim())}>Load run</Button>
        <Button size="sm" variant="outline" onClick={() => { setRunId(""); setAppliedRunId(""); }}>
          <X className="h-3.5 w-3.5 mr-1.5" />Latest
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!error && !data && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />Contacting the migration status host…
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Kpi label="Phase" value={data.phase} tone="text-primary" />
            <Kpi label="Copied" value={totalItems != null ? `${copied ?? 0} / ${totalItems}` : (copied ?? 0)} tone="text-emerald-600" />
            <Kpi label="Current mailbox" value={data.currentMailbox} />
            <Kpi label="Workload / folder" value={data.currentWorkload || data.currentFolder} />
          </div>

          <div>
            <div className="flex justify-between text-xs text-muted-foreground mb-1">
              <span>{data.targetMailbox ? `→ ${data.targetMailbox}` : `Run ${String(data.runId || "latest").slice(0, 8)}`}</span>
              <span>{pct != null ? `${pct}%` : "progress unavailable"}</span>
            </div>
            <div className="h-2.5 bg-muted rounded-full overflow-hidden">
              <div className="h-full bg-primary transition-all" style={{ width: `${pct ?? 0}%` }} />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-muted-foreground">
            <div className="truncate" title={data.runId}>runId: <span className="font-mono text-foreground">{data.runId || "—"}</span></div>
            <div className="truncate">updatedAt: <span className="text-foreground">{data.updatedAt ? new Date(data.updatedAt).toLocaleString() : "—"}</span></div>
            <div className="truncate" title={sourceTenant?.tenant_id}>source tenant: <span className="font-mono text-foreground">{sourceTenant?.tenant_id || "not selected"}</span></div>
            <div className="truncate" title={targetTenant?.tenant_id}>target tenant: <span className="font-mono text-foreground">{targetTenant?.tenant_id || "not selected"}</span></div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Tenant IDs are shown for confirmation only — the external tool reads its own source/target configuration.
          </p>

          {Array.isArray(data.steps) && data.steps.length > 0 && (
            <div className="border rounded-lg divide-y">
              {data.steps.map((s, i) => {
                const ts = s.finishedAt || s.completedAt || s.startedAt || s.ts;
                return (
                  <div key={i} className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                    <span className="truncate">{s.name || s.label || s.step || `Step ${i + 1}`}</span>
                    <span className="flex items-center gap-2 shrink-0 text-muted-foreground">
                      {ts ? <span>{new Date(ts).toLocaleTimeString()}</span> : null}
                      <span className="capitalize text-foreground">{s.status || ""}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {errors.length > 0 && (
            <div className="border border-destructive/30 rounded-lg divide-y divide-destructive/20">
              {errors.map((e, i) => (
                <div key={i} className="px-3 py-2 text-sm">
                  <div className="flex items-center gap-2 text-destructive font-medium">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {e.event || "error"}
                    {e.ts ? <span className="text-xs font-normal text-muted-foreground">{new Date(e.ts).toLocaleTimeString()}</span> : null}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 break-words">{e.message}</p>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}