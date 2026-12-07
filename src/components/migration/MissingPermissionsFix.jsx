import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Copy, Check, Terminal } from "lucide-react";

// The tenant administrator can grant consent, but consent only covers permissions
// the app registration already declares. This builds the Microsoft Graph PowerShell
// that adds the missing application permissions without touching other APIs.
function buildScript(clientId, missing) {
  const wanted = missing.map((permission) => `  '${permission}'`).join("\n");
  return [
    "# PowerShell 7 - run as a Global Administrator of the tenant",
    "Connect-MgGraph -Scopes 'Application.ReadWrite.All','AppRoleAssignment.ReadWrite.All','Directory.Read.All'",
    `$appId = '${clientId}'`,
    "$graph = Get-MgServicePrincipal -Filter \"appId eq '00000003-0000-0000-c000-000000000000'\"",
    "$wanted = @(",
    wanted,
    ")",
    "$roles = $graph.AppRoles | Where-Object { $_.Value -in $wanted -and $_.AllowedMemberTypes -contains 'Application' }",
    "$app = Get-MgApplication -Filter \"appId eq '$appId'\"",
    "$otherApis = @($app.RequiredResourceAccess | Where-Object { $_.ResourceAppId -ne $graph.AppId })",
    "$current = @($app.RequiredResourceAccess | Where-Object { $_.ResourceAppId -eq $graph.AppId } | ForEach-Object { $_.ResourceAccess })",
    "$merged = @($current + @($roles | ForEach-Object { @{ id = $_.Id; type = 'Role' } })) | Sort-Object id -Unique",
    "Update-MgApplication -ApplicationId $app.Id -RequiredResourceAccess @($otherApis + @{ resourceAppId = $graph.AppId; resourceAccess = $merged })",
    "",
    "# Then grant admin consent again from the app (Sign in & grant permissions).",
  ].join("\n");
}

export default function MissingPermissionsFix({ clientId, missing = [] }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!missing.length) return null;

  const script = buildScript(clientId || "<application client id>", missing);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(script);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard unavailable — the script stays visible on screen
    }
  };

  return (
    <div className="mt-3">
      <Button variant="outline" size="sm" className="gap-2" onClick={() => setOpen(!open)}>
        <Terminal className="h-3.5 w-3.5" />
        {open ? "Hide permission fix" : `Add the ${missing.length} missing permission(s)`}
      </Button>
      {open && (
        <div className="mt-2 border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border-b border-slate-200">
            <span className="text-[11px] text-slate-600">
              Adds only these Microsoft Graph application permissions to app registration {clientId || "—"}
            </span>
            <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" onClick={copy}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <pre className="p-3 text-[11px] leading-relaxed overflow-auto max-h-72 bg-slate-900 text-slate-100">{script}</pre>
        </div>
      )}
    </div>
  );
}