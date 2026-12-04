import React from "react";
import {
  AlertTriangle, ArrowRight, BadgeCheck, Building2, CheckCircle2, Copy, ExternalLink, Info,
  Loader2, ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

export function ErrorNote({ message }) {
  if (!message) return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
      <span className="break-words">{message}</span>
    </div>
  );
}

export function InfoNote({ children }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <Info className="h-3.5 w-3.5 mt-0.5 shrink-0 text-primary" />
      <span>{children}</span>
    </div>
  );
}

export function IdentifyPanel({ value, onChange, onNext, busy, error }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-heading font-semibold">Which tenant is the source?</h3>
        <p className="text-sm text-muted-foreground mt-1">
          Enter the source Microsoft 365 tenant's domain or Azure tenant ID. It is resolved automatically —
          no client ID or secret is entered.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs">Tenant domain or Azure tenant ID</Label>
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="contoso.com or 00000000-0000-0000-0000-000000000000"
          className="font-mono text-sm"
        />
      </div>
      <ErrorNote message={error} />
      <div className="flex justify-end">
        <Button onClick={onNext} disabled={busy || !String(value || "").trim()} className="gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Building2 className="h-4 w-4" />}
          Resolve tenant
        </Button>
      </div>
    </div>
  );
}

export function SignInPanel({ identity, onBack, onNext, busy, error }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-heading font-semibold">Sign in to the source tenant</h3>
        <p className="text-sm text-muted-foreground mt-1">
          The next step registers this app in the source tenant. It must be completed by a{" "}
          <span className="font-medium text-foreground">Global Administrator</span> of that tenant.
        </p>
      </div>
      <div className="rounded-lg border bg-muted/30 p-3 space-y-1 text-sm">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Source tenant</p>
        <p className="font-mono text-xs break-all">{identity?.azure_tenant_id}</p>
        {identity?.domain && <p className="text-xs text-muted-foreground">{identity.domain}</p>}
      </div>
      <Button variant="outline" asChild className="gap-2">
        <a
          href={`https://login.microsoftonline.com/${identity?.azure_tenant_id}/oauth2/v2.0/authorize`}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink className="h-4 w-4" /> Open Microsoft sign-in for this tenant
        </a>
      </Button>
      <InfoNote>
        Sign in there as the tenant's Global Administrator, then come back to this window. Nothing is written to
        the tenant until you grant consent on the next screen.
      </InfoNote>
      <ErrorNote message={error} />
      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack} disabled={busy}>Back</Button>
        <Button onClick={onNext} disabled={busy} className="gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
          Continue to admin consent
        </Button>
      </div>
    </div>
  );
}

export function ConsentPanel({ connection, onBack, onNext, onCopy, copied, error }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-heading font-semibold">Grant admin consent</h3>
        <p className="text-sm text-muted-foreground mt-1">
          Open the link below as the tenant's Global Administrator and accept. This registers the app in the
          source tenant — there is no secret to copy.
        </p>
      </div>
      <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Admin consent URL</p>
        <p className="font-mono text-[11px] break-all">{connection?.consent_url || "—"}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onCopy} className="gap-1.5">
            {copied ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy link"}
          </Button>
          <Button size="sm" asChild className="gap-1.5">
            <a href={connection?.consent_url} target="_blank" rel="noreferrer">
              <ExternalLink className="h-3.5 w-3.5" /> Open consent page
            </a>
          </Button>
        </div>
      </div>
      <InfoNote>
        The consent page lists the application permissions this app requests for the migration (directory read and
        write). Accept only if you are the tenant's administrator.
      </InfoNote>
      <ErrorNote message={error} />
      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button onClick={onNext} className="gap-2">
          Consent granted — verify <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export function VerifyPanel({ connection, busy, error, onVerify, onBack }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-heading font-semibold">Verify the connection</h3>
        <p className="text-sm text-muted-foreground mt-1">
          This asks Microsoft for a token in the source tenant using the consented registration and reads the
          organisation. It proves the connection works before any migration is planned.
        </p>
      </div>
      <div className="rounded-lg border bg-muted/30 p-3 text-xs space-y-1">
        <p><span className="text-muted-foreground">Tenant:</span> <span className="font-mono">{connection?.azure_tenant_id}</span></p>
        <p><span className="text-muted-foreground">Client ID:</span> <span className="font-mono break-all">{connection?.client_id || "—"}</span></p>
        <p><span className="text-muted-foreground">Status:</span> <Badge variant="outline" className="text-[10px]">{connection?.status || "pending_consent"}</Badge></p>
      </div>
      <ErrorNote message={error} />
      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack} disabled={busy}>Back</Button>
        <Button onClick={onVerify} disabled={busy} className="gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
          {busy ? "Verifying…" : "Verify connection"}
        </Button>
      </div>
    </div>
  );
}

export function ConfirmPanel({ connection, org, onBack, onNext }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-heading font-semibold">Confirm the source connection</h3>
        <p className="text-sm text-muted-foreground mt-1">
          Verified. This tenant is now available as a migration source.
        </p>
      </div>
      <div className="rounded-lg border p-4 space-y-2 text-sm">
        <div className="flex items-center gap-2">
          <BadgeCheck className="h-4 w-4 text-emerald-600" />
          <span className="font-medium">{org?.display_name || connection?.display_name || "Source tenant"}</span>
          <Badge className="ml-auto bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">Live</Badge>
        </div>
        <p className="text-xs"><span className="text-muted-foreground">Tenant ID:</span> <span className="font-mono break-all">{connection?.azure_tenant_id}</span></p>
        {org?.domains?.length > 0 && (
          <p className="text-xs"><span className="text-muted-foreground">Verified domains:</span> {org.domains.join(", ")}</p>
        )}
        <p className="text-xs"><span className="text-muted-foreground">Registration:</span> automatic (admin consent)</p>
        {org?.permissions && <p className="text-xs"><span className="text-muted-foreground">Permission check:</span> {org.permissions}</p>}
      </div>
      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button onClick={onNext} className="gap-2">
          Confirm connection <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export function ContinuePanel({ connection, org, onContinue, onRestart }) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-5 text-center">
        <BadgeCheck className="h-9 w-9 text-emerald-600 mx-auto mb-2" />
        <p className="font-semibold text-emerald-900">Source connection is live</p>
        <p className="text-sm text-emerald-700 mt-1">
          {org?.display_name || connection?.display_name || connection?.domain || "The tenant"} is registered and
          ready for mailbox and workload selection.
        </p>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onRestart}>Connect another tenant</Button>
        <Button onClick={onContinue} className="gap-2">
          Continue to mailbox &amp; workload selection <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}