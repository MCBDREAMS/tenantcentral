import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Copy, Check, Terminal, AlertCircle } from "lucide-react";

// Tenant consent only covers permissions the app registration already declares, so
// the missing ones have to be added to the registration first. This builds a script
// that adds them and grants admin consent for them in one pass, using raw Graph REST
// calls (no SDK object binding that can fail) and leaving every other API entry alone.
function buildScript(clientId, missing) {
  const wanted = missing.map((permission) => `'${permission}'`).join(", ");
  return `# Run in PowerShell 7 as a Global Administrator (or Privileged Role Administrator)
# of the tenant. Adds the ${missing.length} missing Microsoft Graph application
# permission(s) to app registration ${clientId} and grants admin consent for them.

$ErrorActionPreference = 'Stop'

if (-not (Get-Module -ListAvailable Microsoft.Graph.Authentication)) {
    Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication
Connect-MgGraph -Scopes 'Application.ReadWrite.All','AppRoleAssignment.ReadWrite.All','Directory.Read.All'

$appId       = '${clientId}'
$graphAppId  = '00000003-0000-0000-c000-000000000000'
$wantedNames = @(${wanted})

# 1. Resolve each permission name to its Microsoft Graph app role id
$graphSp = Invoke-MgGraphRequest -Method GET -Uri "https://graph.microsoft.com/v1.0/servicePrincipals(appId='$graphAppId')"
$roles = @()
foreach ($name in $wantedNames) {
    $role = $graphSp.appRoles | Where-Object { $_.value -eq $name -and $_.allowedMemberTypes -contains 'Application' } | Select-Object -First 1
    if ($role) { $roles += $role } else { Write-Warning "Microsoft Graph has no application permission named $name - skipped." }
}
if ($roles.Count -eq 0) { throw 'None of the requested permissions exist on Microsoft Graph.' }

# 2. Add them to the app registration, keeping every other API entry as it is
$app = Invoke-MgGraphRequest -Method GET -Uri "https://graph.microsoft.com/v1.0/applications(appId='$appId')"
if (-not $app) { throw "No app registration with client id $appId was found in this tenant." }

$required = @()
foreach ($ra in @($app.requiredResourceAccess)) {
    if (-not $ra) { continue }
    $access = @()
    foreach ($a in @($ra.resourceAccess)) {
        if (-not $a) { continue }
        $access += @{ id = $a.id; type = $a.type }
    }
    $required += @{ resourceAppId = $ra.resourceAppId; resourceAccess = $access }
}

$graphEntry = $required | Where-Object { $_.resourceAppId -eq $graphAppId } | Select-Object -First 1
if (-not $graphEntry) {
    $graphEntry = @{ resourceAppId = $graphAppId; resourceAccess = @() }
    $required += $graphEntry
}
foreach ($role in $roles) {
    if (-not ($graphEntry.resourceAccess | Where-Object { $_.id -eq $role.id })) {
        $graphEntry.resourceAccess += @{ id = $role.id; type = 'Role' }
    }
}

$patch = @{ requiredResourceAccess = $required } | ConvertTo-Json -Depth 10
Invoke-MgGraphRequest -Method PATCH -Uri "https://graph.microsoft.com/v1.0/applications/$($app.id)" -Body $patch
Write-Host "Permissions added to the app registration."

# 3. Grant tenant-wide admin consent for those permissions
$clientSp = Invoke-MgGraphRequest -Method GET -Uri "https://graph.microsoft.com/v1.0/servicePrincipals(appId='$appId')"
if (-not $clientSp) {
    $clientSp = Invoke-MgGraphRequest -Method POST -Uri 'https://graph.microsoft.com/v1.0/servicePrincipals' -Body (@{ appId = $appId } | ConvertTo-Json)
}

$assigned = @((Invoke-MgGraphRequest -Method GET -Uri "https://graph.microsoft.com/v1.0/servicePrincipals/$($graphSp.id)/appRoleAssignedTo").value)
foreach ($role in $roles) {
    $already = $assigned | Where-Object { $_.principalId -eq $clientSp.id -and $_.appRoleId -eq $role.id }
    if ($already) {
        Write-Host "Already consented: $($role.value)"
        continue
    }
    $grant = @{ principalId = $clientSp.id; resourceId = $graphSp.id; appRoleId = $role.id } | ConvertTo-Json
    Invoke-MgGraphRequest -Method POST -Uri "https://graph.microsoft.com/v1.0/servicePrincipals/$($graphSp.id)/appRoleAssignedTo" -Body $grant | Out-Null
    Write-Host "Consent granted: $($role.value)"
}

Write-Host ''
Write-Host "Done - $($roles.Count) permission(s) added and consented." -ForegroundColor Green
Write-Host 'Back in the app, press Recheck. New app tokens pick the permissions up within a minute.'
`;
}

export default function MissingPermissionsFix({ clientId, missing = [] }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const list = [...new Set(missing)];
  if (!list.length) return null;

  if (!clientId) {
    return (
      <div className="mt-3 flex items-start gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
        <span>
          No app registration client id is configured for this tenant, so the permission script cannot be built.
          Add the client id and secret on the Tenants page first.
        </span>
      </div>
    );
  }

  const script = buildScript(clientId, list);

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
        {open ? "Hide permission fix" : `Add the ${list.length} missing permission(s)`}
      </Button>
      {open && (
        <div className="mt-2 border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border-b border-slate-200">
            <span className="text-[11px] text-slate-600">
              Adds these Microsoft Graph application permissions to app registration {clientId} and grants consent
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