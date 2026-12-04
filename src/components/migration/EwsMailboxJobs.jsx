import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Mail, Play, RefreshCw, Terminal } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { fetchMigrationStatus } from "@/lib/migrationStatusClient";
import { Button } from "@/components/ui/button";

const POLL_MS = 5000;

const STATUS_STYLE = {
  queued: "bg-muted text-muted-foreground border-border",
  running: "bg-primary/10 text-primary border-primary/30",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-destructive/10 text-destructive border-destructive/30",
  blocked: "bg-amber-50 text-amber-700 border-amber-200",
};

function fmt(ts) {
  return ts ? new Date(ts).toLocaleString() : "—";
}

// Mailbox CONTENT is copied by the external EWS tool (tc-migrate) on the migration host; Graph
// only provisions the identities. This panel starts that job and shows its live progress from
// the tool's own status API (the same one migrationStatus proxies).
export default function EwsMailboxJobs({ batchId }) {
  const [jobs, setJobs] = useState([]);
  const [configured, setConfigured] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [live, setLive] = useState(null);
  const [probe, setProbe] = useState(null);

  const load = useCallback(async () => {
    const res = await base44.functions.invoke("ewsMailboxJob", { action: "list", batch_id: batchId || undefined });
    setJobs(res.data.jobs || []);
    setConfigured(res.data.trigger_configured !== false);
  }, [batchId]);

  useEffect(() => {
    load().catch((e) => setError(e.response?.data?.error || e.message));
  }, [load]);

  // Poll the EWS tool for the newest active run so progress is live, not a stored snapshot.
  const active = jobs.find((j) => j.run_id && ["queued", "running"].includes(j.status));
  useEffect(() => {
    if (!active) { setLive(null); return; }
    let cancelled = false;
    let timer;
    const poll = async () => {
      let terminal = false;
      try {
        const payload = await fetchMigrationStatus(active.run_id);
        if (!cancelled) setLive({ jobId: active.id, payload });
        terminal = ["completed", "failed"].includes(String(payload?.status || "").toLowerCase());
      } catch (e) {
        if (!cancelled) setLive({ jobId: active.id, error: e.response?.data?.error || e.message });
      }
      // A finished run is stored once so the job list stops polling and keeps its outcome.
      if (terminal && !cancelled) { await load().catch(() => {}); return; }
      if (!cancelled) timer = setTimeout(poll, POLL_MS);
    };
    poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active?.id, active?.run_id, load]);

  const start = async () => {
    if (!batchId) { setError("Open a batch first — the EWS job is started for one batch at a time."); return; }
    setBusy(true); setError("");
    try {
      const res = await base44.functions.invoke("ewsMailboxJob", { action: "trigger", batch_id: batchId });
      if (!res.data?.success && res.data?.message) setError(res.data.message);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally { setBusy(false); }
  };

  // Readiness check that copies nothing: host /health plus a POST with an empty mailbox list.
  const checkHost = async () => {
    setBusy(true); setError(""); setProbe(null);
    try {
      const res = await base44.functions.invoke("ewsMailboxJob", { action: "probe" });
      setProbe(res.data);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally { setBusy(false); }
  };

  const refresh = async (job) => {
    setBusy(true); setError("");
    try {
      const res = await base44.functions.invoke("ewsMailboxJob", { action: "refresh", job_id: job.id });
      if (res.data?.error) setError(res.data.error);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="bg-card border rounded-xl p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h3 className="font-medium flex items-center gap-2">
            <Mail className="h-4 w-4 text-primary" />
            Mailbox content — Graph (tc-migrate)
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Mail, calendar, contacts, tasks and archives are copied over Graph by the external tc-migrate tool on the migration host.
            The app handles identity, licensing, groups, Teams, SharePoint and OneDrive.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={checkHost} disabled={busy}>
            <Terminal className="h-3.5 w-3.5 mr-1.5" />Check host
          </Button>
          <Button size="sm" onClick={start} disabled={busy || !batchId}>
            {busy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Play className="h-3.5 w-3.5 mr-1.5" />}
            Start mailbox content
          </Button>
        </div>
      </div>

      {!configured && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <Terminal className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            No job-trigger endpoint is configured. Base44 posts to <code className="font-mono">/v1/mailbox-jobs</code> on the
            migration status host, so the Ubuntu side still needs that endpoint next to <code className="font-mono">serve-status</code>:
            it receives <code className="font-mono">runId</code>, <code className="font-mono">approvalRequestId</code>, the tenant ids
            and the mailbox pairs, then runs <code className="font-mono">npm run dev -- mailbox-copy &lt;source&gt; &lt;target&gt; --approval &lt;id&gt;</code> per pair
            and publishes progress under that run id.
          </span>
        </div>
      )}

      {probe && (
        <div className={`rounded-lg border px-3 py-2 text-xs ${probe.reachable ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-800"}`}>
          <p>
            Host {probe.reachable ? "reachable" : "unreachable"} · /health {probe.health?.status ?? "—"} ·
            trigger POST {probe.post?.status ?? probe.post?.error ?? "not attempted"}
            {probe.trigger_live != null && <> · trigger {probe.trigger_live ? "live" : "not serving"}</>}
          </p>
          {probe.hint && <p className="text-[11px] mt-1 break-words">{probe.hint}</p>}
          <p className="text-[11px] mt-0.5 opacity-80">
            The check posts an empty mailbox list, so no mailbox content is copied.
          </p>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {jobs.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No mailbox content job yet. It starts automatically when a batch with mailboxes finishes its identity pass, or
          start it here once the target accounts exist.
        </p>
      )}

      {jobs.map((job) => {
        const isActive = active?.id === job.id;
        const payload = isActive ? live?.payload : null;
        const pct = typeof payload?.percentComplete === "number"
          ? Math.max(0, Math.min(100, Math.round(payload.percentComplete)))
          : job.percent_complete || 0;
        const status = (isActive && payload?.status) || job.status;
        const phase = (isActive && payload?.phase) || job.phase;
        const copied = isActive && payload?.itemsCopied != null ? payload.itemsCopied : job.items_copied;
        const totalItems = isActive && payload?.itemsTotal != null ? payload.itemsTotal : job.items_total;
        const currentMailbox = (isActive && payload?.currentMailbox) || job.current_mailbox;
        const errors = (isActive && Array.isArray(payload?.errors) ? payload.errors : job.errors) || [];
        const steps = (isActive && Array.isArray(payload?.steps) ? payload.steps : job.steps) || [];

        return (
          <div key={job.id} className="border rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`text-xs px-2 py-0.5 rounded-full border capitalize ${STATUS_STYLE[status] || STATUS_STYLE.queued}`}>
                  {status}
                </span>
                <span className="text-sm font-medium truncate">{job.batch_name}</span>
                <span className="text-xs text-muted-foreground">{job.mailbox_count} mailbox(es)</span>
              </div>
              <div className="flex items-center gap-2">
                {isActive && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                <Button size="sm" variant="outline" onClick={() => refresh(job)} disabled={busy || !job.run_id}>
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />Sync
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              <div><span className="text-muted-foreground">Phase: </span>{phase || "—"}</div>
              <div><span className="text-muted-foreground">Copied: </span>{totalItems ? `${copied} / ${totalItems}` : copied || 0}</div>
              <div className="truncate" title={currentMailbox}><span className="text-muted-foreground">Current: </span>{currentMailbox || "—"}</div>
              <div><span className="text-muted-foreground">Polled: </span>{fmt(job.last_polled_at)}</div>
            </div>

            <div>
              <div className="flex justify-between text-xs text-muted-foreground mb-1">
                <span className="truncate font-mono" title={job.run_id}>{job.run_id || "no run id"}</span>
                <span>{pct}%</span>
              </div>
              <div className="h-2 bg-muted rounded-full overflow-hidden">
                <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
              </div>
            </div>

            {job.message && <p className="text-xs text-muted-foreground break-words">{job.message}</p>}
            {isActive && live?.error && <p className="text-xs text-destructive break-words">{live.error}</p>}

            {steps.length > 0 && (
              <div className="border rounded-md divide-y text-xs">
                {steps.map((s, i) => (
                  <div key={i} className="px-2 py-1 flex items-center justify-between gap-2">
                    <span className="truncate">{s.name || s.label || s.step || `Step ${i + 1}`}</span>
                    <span className="text-muted-foreground capitalize shrink-0">{s.status || ""}</span>
                  </div>
                ))}
              </div>
            )}

            {errors.length > 0 && (
              <div className="border border-destructive/30 rounded-md divide-y divide-destructive/20 text-xs">
                {errors.map((e, i) => (
                  <div key={i} className="px-2 py-1.5">
                    <span className="text-destructive font-medium">{e.event || "error"}</span>
                    <p className="text-muted-foreground break-words mt-0.5">{e.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}