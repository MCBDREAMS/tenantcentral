import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Check, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  IdentifyPanel, SignInPanel, ConsentPanel, VerifyPanel, ConfirmPanel, ContinuePanel,
} from "./SourceConnectionSteps";

const STEPS = ["Tenant", "Sign in", "Admin consent", "Verify", "Confirm", "Continue"];

function domainsOf(connection) {
  try {
    return JSON.parse(connection?.verified_domains || "[]");
  } catch {
    return [];
  }
}

// The six-screen automatic source-connection flow. Used by the migration wizard and
// the Tenants UI alike — both call the same sourceConnection service.
export default function SourceConnectionFlow({ initialTenant, onConnected, onCancel }) {
  const [step, setStep] = useState(0);
  const [input, setInput] = useState(initialTenant?.domain || initialTenant?.tenant_id || "");
  const [identity, setIdentity] = useState(
    initialTenant?.tenant_id ? { azure_tenant_id: initialTenant.tenant_id, domain: initialTenant.domain || "" } : null,
  );
  const [connection, setConnection] = useState(null);
  const [org, setOrg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const call = async (action, payload) => {
    setBusy(true);
    setError("");
    try {
      const res = await base44.functions.invoke("sourceConnection", { action, ...payload });
      if (res.data?.error) throw new Error(res.data.error);
      return res.data;
    } catch (e) {
      setError(e.response?.data?.error || e.message || "The request failed.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const identify = async () => {
    const data = await call("resolve", { tenant: input });
    if (!data) return;
    setIdentity(data.identity);
    setConnection(data.connection || null);
    if (data.connection?.status === "live") {
      setOrg({
        display_name: data.connection.display_name,
        domains: domainsOf(data.connection),
        permissions: data.connection.permissions_summary,
      });
      setStep(5);
      return;
    }
    setStep(1);
  };

  const beginRegistration = async () => {
    const data = await call("start", { azure_tenant_id: identity?.azure_tenant_id, domain: identity?.domain });
    if (!data?.connection) return;
    setConnection(data.connection);
    setStep(2);
  };

  const verify = async () => {
    const data = await call("verify", { connection_id: connection?.id });
    if (!data?.success) return;
    setConnection(data.connection);
    setOrg(data.organization);
    setStep(4);
  };

  const copyConsent = async () => {
    try {
      await navigator.clipboard.writeText(connection?.consent_url || "");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the link — select the URL and copy it manually.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1 overflow-x-auto pb-1">
        {STEPS.map((s, i) => (
          <div key={s} className="flex items-center gap-1 shrink-0">
            <span
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border ${
                i === step
                  ? "bg-primary text-primary-foreground border-primary"
                  : i < step
                    ? "bg-primary/10 text-primary border-primary/30"
                    : "bg-card text-muted-foreground border-border"
              }`}
            >
              <span className="h-4 w-4 rounded-full flex items-center justify-center text-[10px] bg-black/10">
                {i < step ? <Check className="h-2.5 w-2.5" /> : i + 1}
              </span>
              {s}
            </span>
            {i < STEPS.length - 1 && <ChevronsRight className="h-3 w-3 text-muted-foreground" />}
          </div>
        ))}
      </div>

      <div className="rounded-xl border bg-card p-5">
        {step === 0 && (
          <IdentifyPanel value={input} onChange={setInput} onNext={identify} busy={busy} error={error} />
        )}
        {step === 1 && (
          <SignInPanel identity={identity} onBack={() => setStep(0)} onNext={beginRegistration} busy={busy} error={error} />
        )}
        {step === 2 && (
          <ConsentPanel
            connection={connection}
            onBack={() => setStep(1)}
            onNext={() => { setError(""); setStep(3); }}
            onCopy={copyConsent}
            copied={copied}
            error={error}
          />
        )}
        {step === 3 && (
          <VerifyPanel connection={connection} busy={busy} error={error} onVerify={verify} onBack={() => setStep(2)} />
        )}
        {step === 4 && (
          <ConfirmPanel connection={connection} org={org} onBack={() => setStep(3)} onNext={() => setStep(5)} />
        )}
        {step === 5 && (
          <ContinuePanel
            connection={connection}
            org={org}
            onContinue={() =>
              onConnected?.({
                tenantRecordId: connection?.tenant_record_id,
                azureTenantId: connection?.azure_tenant_id,
                displayName: connection?.display_name,
              })
            }
            onRestart={() => {
              setStep(0);
              setInput("");
              setIdentity(null);
              setConnection(null);
              setOrg(null);
              setError("");
            }}
          />
        )}
      </div>

      {onCancel && (
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      )}
    </div>
  );
}