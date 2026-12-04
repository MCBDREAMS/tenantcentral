import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Loader2, RefreshCw, Search } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import MailboxPicker from "./MailboxPicker";

const STATUS = {
  exact_smtp: { label: "Matched · same SMTP", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  local_part: { label: "Matched · same local part", className: "bg-blue-50 text-blue-700 border-blue-200" },
  manual: { label: "Matched · chosen", className: "bg-blue-50 text-blue-700 border-blue-200" },
  ambiguous: { label: "Ambiguous — choose one", className: "bg-amber-50 text-amber-800 border-amber-200" },
  no_match: { label: "No match — choose or create", className: "bg-muted text-muted-foreground border-border" },
  create: { label: "Create new mailbox", className: "bg-purple-50 text-purple-700 border-purple-200" },
};

// SCREEN 8 — connect the target, discover its mailboxes, and match each included source
// mailbox to a target mailbox. Everything is discovered live; nothing is typed in by hand.
export default function MigrationTargetMatching({ sourceTenant, targetTenant, scope, mappings, setMappings, onUnresolved }) {
  const [sourceBoxes, setSourceBoxes] = useState([]);
  const [targetBoxes, setTargetBoxes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pickerFor, setPickerFor] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const sourceId = sourceTenant?.tenant_id || "";
  const targetId = targetTenant?.tenant_id || "";

  useEffect(() => {
    if (!sourceId || !targetId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([
      base44.functions.invoke("sourceConnection", { action: "mailboxes", azure_tenant_id: sourceId }),
      base44.functions.invoke("sourceConnection", { action: "mailboxes", azure_tenant_id: targetId }),
    ])
      .then(([src, tgt]) => {
        if (cancelled) return;
        if (src.data?.error) throw new Error(`Source tenant: ${src.data.error}`);
        if (tgt.data?.error) throw new Error(`Target tenant: ${tgt.data.error}`);
        setSourceBoxes(src.data?.mailboxes || []);
        setTargetBoxes(tgt.data?.mailboxes || []);
      })
      .catch((e) => { if (!cancelled) setError(e.response?.data?.error || e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [sourceId, targetId, reloadKey]);

  // The source side is Screen 7's final set: include − exclude.
  const sources = useMemo(() => {
    const excluded = new Set(scope.exclude.map((s) => String(s).toLowerCase()));
    const include = new Set(scope.include.map((s) => String(s).toLowerCase()));
    const base = scope.mode === "specific" ? sourceBoxes.filter((m) => include.has(m.smtp)) : sourceBoxes;
    return base.filter((m) => !excluded.has(m.smtp));
  }, [sourceBoxes, scope]);

  // Propose a target for every source: exact SMTP first, then a unique local-part match.
  useEffect(() => {
    if (sources.length === 0) return;
    setMappings((prev) => {
      const next = { ...prev };
      sources.forEach((s) => {
        if (next[s.smtp]?.targetSmtp || next[s.smtp]?.decided) return;
        const exact = targetBoxes.find((t) => t.smtp === s.smtp);
        if (exact) { next[s.smtp] = { targetSmtp: exact.smtp, matchType: "exact_smtp" }; return; }
        const local = s.smtp.split("@")[0];
        const hits = targetBoxes.filter((t) => t.smtp.split("@")[0] === local);
        if (hits.length === 1) next[s.smtp] = { targetSmtp: hits[0].smtp, matchType: "local_part" };
        else if (hits.length > 1) next[s.smtp] = { targetSmtp: "", matchType: "ambiguous", candidates: hits.map((h) => h.smtp) };
        else next[s.smtp] = { targetSmtp: "", matchType: "no_match" };
      });
      return next;
    });
  }, [sources, targetBoxes]);

  const unresolved = sources.filter((s) => {
    const m = mappings[s.smtp];
    return !m || (!m.targetSmtp && !m.decided);
  }).length;

  useEffect(() => { onUnresolved?.(unresolved); }, [unresolved]);

  const decide = (smtp, value) => setMappings((prev) => ({ ...prev, [smtp]: value }));

  return (
    <div className="space-y-4">
      <div className="bg-card border rounded-xl p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="font-medium">Match source mailboxes to the target</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {loading
                ? "Scanning the target tenant…"
                : `${sources.length} source mailbox(es) · ${targetBoxes.length} target mailbox(es) discovered · ${unresolved} unresolved`}
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setReloadKey((k) => k + 1)} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />Rescan target
          </Button>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />Discovering mailboxes in both tenants…
          </div>
        ) : sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">No source mailbox is in scope — go back to the mailbox step.</p>
        ) : (
          <div className="border rounded-lg overflow-auto max-h-[420px]">
            <table className="w-full text-sm">
              <thead className="bg-muted sticky top-0">
                <tr>
                  <th className="text-left p-2 font-medium">Source mailbox</th>
                  <th className="text-left p-2 font-medium">Status</th>
                  <th className="text-left p-2 font-medium">Target mailbox</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => {
                  const m = mappings[s.smtp] || {};
                  const status = STATUS[m.matchType] || STATUS.no_match;
                  return (
                    <tr key={s.smtp} className="border-t align-top">
                      <td className="p-2">
                        <div className="truncate">{s.displayName}</div>
                        <div className="text-xs text-muted-foreground truncate">{s.smtp}</div>
                      </td>
                      <td className="p-2">
                        <Badge className={`border text-[10px] ${status.className}`}>{status.label}</Badge>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          {m.targetSmtp ? (
                            <span className="text-xs inline-flex items-center gap-1">
                              <ArrowRight className="h-3 w-3 text-muted-foreground" />{m.targetSmtp}
                            </span>
                          ) : m.matchType === "create" ? (
                            <span className="text-xs text-muted-foreground">New mailbox created from the mapped UPN</span>
                          ) : (
                            <span className="text-xs text-muted-foreground">Not resolved</span>
                          )}
                          <Button size="sm" variant="outline" className="h-7" onClick={() => setPickerFor(s.smtp)}>
                            <Search className="h-3 w-3 mr-1" />Choose
                          </Button>
                          {!m.targetSmtp && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7"
                              onClick={() => decide(s.smtp, { targetSmtp: "", matchType: "create", decided: true })}
                            >
                              Create new
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {unresolved > 0 && !loading && sources.length > 0 && (
          <p className="text-xs text-amber-700">
            {unresolved} mailbox(es) still need a target choice before continuing.
          </p>
        )}
      </div>

      <MailboxPicker
        open={!!pickerFor}
        onOpenChange={(open) => !open && setPickerFor(null)}
        title={`Target mailbox for ${pickerFor || ""}`}
        mailboxes={targetBoxes}
        single
        onConfirm={(picked) => {
          if (pickerFor && picked[0]) decide(pickerFor, { targetSmtp: picked[0], matchType: "manual" });
        }}
      />
    </div>
  );
}