import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, FolderTree, Info, Loader2, Mail, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import MailboxPicker from "./MailboxPicker";

// SCREEN 7 — Migrate / don't migrate mailboxes.
// Everything here is driven by the LIVE mailbox inventory of the connected source tenant:
// no placeholder list, no pasted SMTP list. The final migration set is include − exclude.
export default function MigrationMailboxScope({ sourceTenant, scope, setScope, onEffectiveCount }) {
  const tenantId = sourceTenant?.tenant_id || "";
  const [mailboxes, setMailboxes] = useState([]);
  const [publicFolders, setPublicFolders] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [picker, setPicker] = useState(null); // "include" | "exclude" | "preview"

  useEffect(() => {
    if (!tenantId) {
      setMailboxes([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    base44.functions.invoke("sourceConnection", { action: "mailboxes", azure_tenant_id: tenantId })
      .then((res) => {
        if (cancelled) return;
        if (res.data?.error) throw new Error(res.data.error);
        setMailboxes(res.data?.mailboxes || []);
        setPublicFolders(res.data?.public_folders || null);
      })
      .catch((e) => { if (!cancelled) setError(e.response?.data?.error || e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenantId]);

  const effective = useMemo(() => {
    const base = scope.mode === "specific" ? scope.include : mailboxes.map((m) => m.smtp);
    const excluded = new Set(scope.exclude.map((s) => String(s).toLowerCase()));
    return base.filter((smtp) => !excluded.has(String(smtp).toLowerCase()));
  }, [scope.mode, scope.include, scope.exclude, mailboxes]);

  useEffect(() => { onEffectiveCount?.(effective.length); }, [effective.length]);

  const bySmtp = useMemo(
    () => Object.fromEntries(mailboxes.map((m) => [m.smtp, m])),
    [mailboxes],
  );
  const nameFor = (smtp) => bySmtp[smtp]?.displayName || smtp;

  const setMode = (mode) => setScope((s) => ({ ...s, mode }));

  return (
    <div className="space-y-4">
      <div className="bg-card border rounded-xl p-5 space-y-4">
        <div>
          <h3 className="font-medium">Migrate the following mailboxes</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Live inventory from {sourceTenant?.name || "the connected source tenant"}
            {loading ? " — discovering…" : ` — ${mailboxes.length} mailbox(es) found`}.
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />Discovering mailboxes from the source tenant…
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Include</p>

            <div className="flex items-start gap-3 p-3 border rounded-lg">
              <input
                type="radio"
                name="mailbox-mode"
                checked={scope.mode === "all_o365_mailboxes"}
                onChange={() => setMode("all_o365_mailboxes")}
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">All Office 365 mailboxes</div>
                <div className="text-xs text-muted-foreground">
                  Every user mailbox discovered in the source tenant ({mailboxes.length}).
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={() => setPicker("preview")} disabled={mailboxes.length === 0}>
                View list
              </Button>
            </div>

            <div className="flex items-start gap-3 p-3 border rounded-lg">
              <input
                type="radio"
                name="mailbox-mode"
                checked={scope.mode === "specific"}
                onChange={() => setMode("specific")}
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">Specific mailboxes…</div>
                <div className="text-xs text-muted-foreground">
                  {scope.include.length === 0
                    ? "Choose the mailboxes to include from the live list."
                    : `${scope.include.length} mailbox(es) chosen to include.`}
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={() => setPicker("include")} disabled={mailboxes.length === 0}>
                <Mail className="h-3.5 w-3.5 mr-1.5" />Choose mailboxes
              </Button>
            </div>

            {scope.mode === "specific" && scope.include.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pl-1">
                {scope.include.map((smtp) => (
                  <span key={smtp} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-xs">
                    {nameFor(smtp)}
                    <button
                      type="button"
                      onClick={() => setScope((s) => ({ ...s, include: s.include.filter((x) => x !== smtp) }))}
                      aria-label={`Remove ${smtp}`}
                    >
                      <X className="h-3 w-3 text-muted-foreground hover:text-destructive" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-start gap-3 p-3 border rounded-lg bg-muted/20">
              <Checkbox checked={false} disabled className="mt-1" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium flex items-center gap-1.5">
                  <FolderTree className="h-3.5 w-3.5" />Public folders
                </div>
                <div className="text-xs text-muted-foreground">
                  {publicFolders?.reason ||
                    "Public-folder discovery is not available yet, so this option cannot be selected."}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <p className="text-sm font-medium">Don't migrate the following mailboxes</p>
              <p className="text-xs text-muted-foreground">
                Exclusions apply on top of the include selection: final set = include − exclude.
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setPicker("exclude")} disabled={loading || mailboxes.length === 0}>
              Add exclusions
            </Button>
          </div>

          {scope.exclude.length === 0 ? (
            <p className="text-xs text-muted-foreground">No mailboxes excluded.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {scope.exclude.map((smtp) => (
                <span key={smtp} className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/5 px-2 py-0.5 text-xs text-destructive">
                  {nameFor(smtp)}
                  <button
                    type="button"
                    onClick={() => setScope((s) => ({ ...s, exclude: s.exclude.filter((x) => x !== smtp) }))}
                    aria-label={`Remove exclusion ${smtp}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            effective.length === 0
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "border-border bg-muted/30 text-muted-foreground"
          }`}
        >
          <p className="font-medium text-foreground">
            {effective.length} mailbox(es) will be migrated
          </p>
          <p>
            {scope.mode === "specific" ? scope.include.length : mailboxes.length} included −{" "}
            {scope.exclude.length} excluded. Only mailboxes whose accounts are selected in Accounts &amp; Domains
            get an identity in the target; the primary / archive / both choice is set per account there.
          </p>
          {effective.length === 0 && (
            <p className="mt-1">Select at least one mailbox to migrate before continuing.</p>
          )}
        </div>

        {scope.mode === "all_o365_mailboxes" && scope.exclude.length > 0 && (
          <div className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            Excluding every mailbox would leave nothing to migrate — Next stays disabled in that case.
          </div>
        )}
      </div>

      <MailboxPicker
        open={picker === "include"}
        onOpenChange={(open) => !open && setPicker(null)}
        title="Include mailboxes"
        mailboxes={mailboxes}
        selected={scope.include}
        onConfirm={(picked) => setScope((s) => ({ ...s, mode: "specific", include: picked }))}
      />
      <MailboxPicker
        open={picker === "exclude"}
        onOpenChange={(open) => !open && setPicker(null)}
        title="Don't migrate these mailboxes"
        mailboxes={mailboxes}
        selected={scope.exclude}
        onConfirm={(picked) => setScope((s) => ({ ...s, exclude: picked }))}
      />
      <MailboxPicker
        open={picker === "preview"}
        onOpenChange={(open) => !open && setPicker(null)}
        title="All Office 365 mailboxes"
        mailboxes={mailboxes}
        selected={mailboxes.map((m) => m.smtp)}
        readOnly
      />
    </div>
  );
}