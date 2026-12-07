import React, { useEffect, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck, LogIn, Loader2, RefreshCw, CheckCircle2, AlertCircle, Copy, Check, Zap } from "lucide-react";
import MissingPermissionsFix from "@/components/migration/MissingPermissionsFix";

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
  const [awaiting, setAwaiting] = useState("");
  const popupRef = useRef(null);
  const [required, setRequired] = useState([]);
  const [areas, setAreas] = useState({});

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
          ? "Admin consent recorded — the badges below show which application permissions are now granted."
          : outcome === "partial"
            ? `Consent recorded, but ${missing || "some"} application permission(s) are still missing on the app registration.`
            : message || "Admin consent failed.",
    });
    ["tenant_auth", "side", "missing", "message"].forEach((key) => params.delete(key));
    const query = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : ""));
  }, []);

  const load = async (silent = false) => {
    if (!project?.id) return;
    if (!silent) setChecking(true);
    try {
      const res = await base44.functions.invoke("tenantAuth", {
        action: "status",
        project_id: project.id,
      });
      if (res.data?.error) throw new Error(res.data.error);
      setSides(res.data?.sides || {});
      setRedirectUri(res.data?.redirect_uri || "");
      setRequired(res.data?.required || []);
      setAreas(res.data?.areas || {});
      setError("");
    } catch (e) {
      setError(e.response?.data?.error || e.message || "Could not read the tenant permission status.");
    } finally {
      if (!silent) setChecking(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  // The popup posts the consent outcome back here, so the badges refresh without
  // reloading the migration page and losing the current workspace.
  useEffect(() => {
    const onMessage = (event) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== "tenant-consent") return;
      setBanner({ ok: !!data.ok, text: data.message || "Consent finished." });
      setAwaiting("");
      setBusy("");
      load();
      onChanged?.();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  // Safety net: the permission status is re-checked while consent is pending, and
  // the wait ends as soon as the popup is closed.
  useEffect(() => {
    if (!awaiting) return undefined;
    const finish = () => {
      setAwaiting("");
      setBusy("");
      load();
      onChanged?.();
    };
    const timer = setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        finish();
        return;
      }
      load(true);
    }, 4000);
    const stop = setTimeout(finish, 5 * 60 * 1000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaiting, project?.id]);

  const grant = async (side) => {
    if (!project?.id) return;
    setBusy(side);
    setError("");
    setBanner(null);
    // Opened up front so the browser does not treat it as a blocked popup.
    const popup = window.open("", "tenant-consent", "width=920,height=800");
    try {
      const res = await base44.functions.invoke("tenantAuth", {
        action: "start",
        project_id: project.id,
        side,
        popup: true,
        return_to: window.location.href,
      });
      if (res.data?.error) throw new Error(res.data.error);
      if (popup && !popup.closed) {
        popupRef.current = popup;
        popup.location.href = res.data.consent_url;
        setAwaiting(side);
        setBusy("");
        setBanner({
          ok: true,
          text: "Finish the sign-in in the new window. This page updates as soon as consent is granted.",
        });
      } else {
        window.location.href = res.data.consent_url;
      }
    } catch (e) {
      if (popup && !popup.closed) popup.close();
      setError(e.response?.data?.error || e.message || "Could not start the tenant sign-in.");
      setBusy("");
    }
  };

  const recheck = async () => {
    setBusy("recheck");
    await load();
    setBusy("");
    onChanged?.();
  };

  // Adds the missing permissions and grants consent using the app's own token. If
  // Microsoft answers 403 the registration lacks the two bootstrap permissions, and
  // the response says which ones so the panel can point at the script.
  const autoGrant = async (side) => {
    if (!project?.id) return;
    setBusy(`auto-${side}`);
    setError("");
    setBanner(null);
    try {
      const res = await base44.functions.invoke("tenantAuth", {
        action: "auto_grant",
        project_id: project.id,
        side,
      });
      if (res.data?.error && !res.data?.bootstrap?.length) throw new Error(res.data.error);
      const data = res.data || {};
      if (data.bootstrap?.length) {
        setBanner({
          ok: false,
          text: `Microsoft blocked the automatic grant: the app registration needs ${data.bootstrap.join(
            " and ",
          )} granted once by an administrator. Run the script below once, then press Recheck — after that this button works on its own.`,
        });
      } else {
        setBanner({
          ok: true,
          text: `${data.assigned?.length || 0} permission(s) granted automatically${
            data.added?.length ? `, ${data.added.length} added to the app registration` : ""
          }. ${
            data.still_missing?.length
              ? `${data.still_missing.length} still pending — Microsoft refreshes app tokens within a minute, press Recheck shortly.`
              : "All migration permissions are now in place."
          }`,
        });
      }
      await load();
      onChanged?.();
    } catch (e) {
      setError(e.response?.data?.error || e.message || "The automatic grant failed.");
    } finally {
      setBusy("");
    }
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
                  {checking
                    ? "Checking permissions…"
                    : error && !state.status
                      ? "Status unavailable"
                      : state.status === "incomplete"
                        ? `Consent granted · ${state.permissions?.granted?.length || 0} of ${required.length || "?"} permissions`
                        : meta.label}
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
                  <div className="space-y-1">
                    {missing.map((permission) => (
                      <div key={permission} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <code className="text-[10px] bg-amber-50 border border-amber-200 text-amber-800 rounded px-1.5 py-0.5">
                          {permission}
                        </code>
                        {areas[permission] && <span className="text-[10px] text-slate-500">{areas[permission]}</span>}
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1.5">
                    Consent only covers permissions the app registration already declares. Try the automatic grant
                    first; use the script only if Microsoft blocks it.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="gap-2"
                      onClick={() => autoGrant(side)}
                      disabled={!!busy || checking}
                    >
                      {busy === `auto-${side}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5" />
                      )}
                      Grant automatically
                    </Button>
                  </div>
                  <MissingPermissionsFix clientId={state.client_id} missing={missing} />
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
                disabled={!!busy || checking || awaiting === side || state.status === "unconfigured"}
                className="gap-2 mt-3"
              >
                {busy === side || awaiting === side ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" />
                )}
                {awaiting === side
                  ? "Waiting for consent…"
                  : state.status === "granted"
                    ? "Grant again"
                    : "Sign in & grant permissions"}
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