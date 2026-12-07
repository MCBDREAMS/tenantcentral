import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck, LogIn, Loader2, RefreshCw, CheckCircle2, AlertCircle, Copy, Check } from "lucide-react";

const STATUS = {
  granted: { label: "Permissions granted", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  incomplete: {
    label: "Consent given, permissions missing",
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  none: { label: "Not verified", className: "bg-slate-100 text-slate-600 border-slate-200" },
  unconfigured: { label: "No tenant id", className: "bg-red-50 text-red-700 border-red-200" },
};

export default function TenantConsentPanel({ project, onChanged }) {
  const [sides, setSides] = useState({});
  const [redirectUri, setRedirectUri] = useState("");
  const [busy, setBusy] = useState("");
  const [banner, setBanner] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(true);

  // Show the result of a consent round-trip, then clean the query string.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("tenant_auth");
    if (!outcome) return;
    const missing = params.get("missing");
    const message = params.get("message");
    setBanner({
      ok: outcome === "ok",
      text:
        outcome === "ok"
          ? "Admin consent granted — the migration engine can now use this tenant's permissions."
          : outcome === "partial"
            ? `Consent recorded, but ${missing || "some"} application permission(s) are still missing on the app registration.`
            : message || "Admin consent failed.",
    });
    ["tenant_auth", "side", "missing", "message"].forEach((key) => params.delete(key));
    const query = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : ""));
  }, []);

  const load = async () => {
    if (!project?.id) return;
    setChecking(true);
    try {
      const res = await base44.functions.invoke("tenantAuth", {
        action: "status",
        project_id: project.id,
      });
      if (res.data?.error) throw new Error(res.data.error);
      setSides(res.data?.sides || {});
      setRedirectUri(res.data?.redirect_uri || "");
      setError("");
    } catch (e) {
      setError(e.response?.data?.error || e.message || "Could not read the tenant permission status.");
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  const grant = async (side) => {
    if (!project?.id) return;
    setBusy(side);
    setError("");
    setBanner(null);
    try {
      const res = await base44.functions.invoke("tenantAuth", {
        action: "start",
        project_id: project.id,
        side,
        return_to: window.location.href,
      });
      if (res.data?.error) throw new Error(res.data.error);
      window.location.href = res.data.consent_url;
    } catch (e) {
      setError(e.message || "Could not start the tenant sign-in.");
      setBusy("");
    }
  };

  const recheck = async () => {
    setBusy("recheck");
    await load();
    setBusy("");
    onChanged?.();
  };

  const copyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard unavailable — the value is still visible on screen
    }
  };

  if (!project) return (
    <section className="bg-card border border-border rounded-xl p-4 mb-5">
      <h2 className="text-sm font-semibold text-foreground">Tenant permissions</h2>
      <p className="text-xs text-muted-foreground mt-2">Select a migration project above to view and grant its source and target tenant permissions.</p>
    </section>
  );

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 mb-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-semibold text-slate-700">Tenant permissions</h2>
          <span className="text-[11px] text-slate-400">
            sign in to each tenant once to grant the migration permissions
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={recheck} disabled={!!busy || checking} className="gap-2">
          {checking || busy === "recheck" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Recheck
        </Button>
      </div>

      {banner && (
        <div
          className={`flex items-start gap-2 text-xs rounded-lg p-2.5 mb-3 border ${
            banner.ok
              ? "text-emerald-800 bg-emerald-50 border-emerald-200"
              : "text-amber-800 bg-amber-50 border-amber-200"
          }`}
        >
          {banner.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5 mb-3">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {["source", "target"].map((side) => {
          const state = sides[side] || {};
          const meta = STATUS[state.status] || STATUS.none;
          const missing = state.permissions?.missing || [];
          const name =
            state.tenant_name ||
            (side === "source" ? project.source_tenant_name : project.target_tenant_name) ||
            "—";
          return (
            <div key={side} className="border border-slate-200 rounded-lg p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-wider text-slate-400">{side} tenant</p>
                  <p className="text-sm font-medium text-slate-800 truncate">{name}</p>
                </div>
                <Badge variant="outline" className={`${meta.className} text-[11px] shrink-0`}>
                  {checking ? "Checking permissions…" : error && !state.status ? "Status unavailable" : meta.label}
                </Badge>
              </div>

              {state.consented_at && (
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Consent recorded {new Date(state.consented_at).toLocaleString()} by{" "}
                  {state.consented_by || "an administrator"}
                </p>
              )}

              {missing.length > 0 && (
                <div className="mt-2">
                  <p className="text-[11px] font-medium text-amber-700 mb-1">
                    Missing application permissions
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {missing.map((permission) => (
                      <span
                        key={permission}
                        className="text-[10px] bg-amber-50 border border-amber-200 text-amber-800 rounded px-1.5 py-0.5"
                      >
                        {permission}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {state.permissions?.error && (
                <p className="text-[11px] text-red-600 mt-1.5 break-words">{state.permissions.error}</p>
              )}
              {state.permissions && (
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer font-medium text-primary">View granted permissions ({state.permissions.granted?.length || 0})</summary>
                  <ul className="mt-2 space-y-1 text-muted-foreground break-all">
                    {(state.permissions.granted || []).map((permission) => <li key={permission}>{permission}</li>)}
                    {!state.permissions.granted?.length && <li>No application permission claims were returned.</li>}
                  </ul>
                </details>
              )}

              <Button
                size="sm"
                variant={state.status === "granted" ? "outline" : "default"}
                onClick={() => grant(side)}
                disabled={!!busy || checking || state.status === "unconfigured"}
                className="gap-2 mt-3"
              >
                {busy === side ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" />
                )}
                {state.status === "granted" ? "Grant again" : "Sign in & grant permissions"}
              </Button>
            </div>
          );
        })}
      </div>

      {redirectUri && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            The tenant administrator must be a Global Administrator or Privileged Role Administrator. Add the
            missing application permissions to the app registration in Entra ID → App registrations → API
            permissions, and register this redirect URI under Authentication → Web:
          </p>
          <div className="flex items-center gap-2 mt-1">
            <code className="text-[11px] bg-slate-50 border border-slate-200 rounded px-2 py-1 text-slate-700 break-all">
              {redirectUri}
            </code>
            <Button variant="ghost" size="sm" onClick={copyRedirect} className="gap-1.5 shrink-0">
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}