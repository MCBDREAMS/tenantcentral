// PowerShell runbook generator for the migration workspace.
// Every script is plain ASCII (no smart quotes, no emojis) so it pastes cleanly into
// Windows PowerShell 7 / Exchange Online / PnP.PowerShell sessions.

const LABELS = {
  aad_user: "Azure AD users",
  aad_group: "Azure AD groups",
  exchange_mailbox: "Exchange Online mailboxes",
  sharepoint_site: "SharePoint sites",
  teams: "Microsoft Teams",
};

function header(workload, project) {
  const src = project.source_tenant_name || project.source_azure_tenant_id || "<source-tenant>";
  const tgt = project.target_tenant_name || project.target_azure_tenant_id || "<target-tenant>";
  return [
    "# ============================================================",
    `# Tenant Central - ${LABELS[workload] || workload} migration runbook`,
    `# Project       : ${project.name || "Migration project"}`,
    `# Source tenant : ${src}`,
    `# Target tenant : ${tgt}`,
    `# Generated     : ${new Date().toISOString()}`,
    "# Requires      : PowerShell 7+, Microsoft.Graph module",
    "# ============================================================",
    "",
  ].join("\n");
}

function userScript(project) {
  const src = project.source_azure_tenant_id || "<source-tenant-id>";
  const tgt = project.target_azure_tenant_id || "<target-tenant-id>";
  return [
    "Install-Module Microsoft.Graph -Scope CurrentUser -Force -AllowClobber",
    "Import-Module Microsoft.Graph.Authentication, Microsoft.Graph.Users",
    "",
    `Connect-MgGraph -TenantId '${src}' -Scopes 'User.Read.All','Group.Read.All'`,
    "$srcUsers = Get-MgUser -All -Property Id,DisplayName,UserPrincipalName,Mail,GivenName,Surname,JobTitle,Department,OfficeLocation,MobilePhone,AccountEnabled,OnPremisesImmutableId,UsageLocation",
    "$srcUsers | Export-Csv -Path .\\source-users.csv -NoTypeInformation -Encoding UTF8",
    "Write-Host ('Source users: ' + $srcUsers.Count)",
    "Disconnect-MgGraph",
    "",
    `Connect-MgGraph -TenantId '${tgt}' -Scopes 'User.ReadWrite.All','Directory.ReadWrite.All'`,
    "$targetDomain = (Get-MgDomain | Where-Object { $_.IsVerified -and $_.Id -like '*.onmicrosoft.com' } | Select-Object -First 1).Id",
    "if (-not $targetDomain) { $targetDomain = (Get-MgDomain | Where-Object { $_.IsDefault }).Id }",
    "",
    "$results = foreach ($u in $srcUsers) {",
    "    $upn = ($u.UserPrincipalName -replace '@.*$', ('@' + $targetDomain))",
    "    if (Get-MgUser -UserId $upn -ErrorAction SilentlyContinue) {",
    "        [pscustomobject]@{ UserPrincipalName = $upn; Status = 'Skipped'; Detail = 'Already exists in target' }",
    "        continue",
    "    }",
    "    $chars = [char[]]((48..57) + (65..90) + (97..122))",
    "    $password = (-join (1..20 | ForEach-Object { $chars | Get-Random })) + '!Aa1'",
    "    $body = @{",
    "        AccountEnabled    = [bool]$u.AccountEnabled",
    "        DisplayName       = $u.DisplayName",
    "        MailNickname      = ($upn -replace '@.*$', '')",
    "        UserPrincipalName = $upn",
    "        GivenName         = $u.GivenName",
    "        Surname           = $u.Surname",
    "        JobTitle          = $u.JobTitle",
    "        Department        = $u.Department",
    "        OfficeLocation    = $u.OfficeLocation",
    "        MobilePhone       = $u.MobilePhone",
    "        UsageLocation     = if ($u.UsageLocation) { $u.UsageLocation } else { 'US' }",
    "        PasswordProfile   = @{ ForceChangePasswordNextSignIn = $true; Password = $password }",
    "    }",
    "    try {",
    "        $newUser = New-MgUser @body",
    "        if ($u.OnPremisesImmutableId) { Update-MgUser -UserId $newUser.Id -OnPremisesImmutableId $u.OnPremisesImmutableId }",
    "        [pscustomobject]@{ UserPrincipalName = $upn; Status = 'Created'; Detail = $password }",
    "    } catch {",
    "        [pscustomobject]@{ UserPrincipalName = $upn; Status = 'Failed'; Detail = $_.Exception.Message }",
    "    }",
    "}",
    "",
    "$results | Export-Csv -Path .\\identity-users-results.csv -NoTypeInformation -Encoding UTF8",
    "Write-Host 'Temporary passwords are in identity-users-results.csv - deliver them securely and force a change at first sign-in.'",
    "Disconnect-MgGraph",
  ].join("\n");
}

function groupScript(project) {
  const src = project.source_azure_tenant_id || "<source-tenant-id>";
  const tgt = project.target_azure_tenant_id || "<target-tenant-id>";
  return [
    "Install-Module Microsoft.Graph -Scope CurrentUser -Force -AllowClobber",
    "Import-Module Microsoft.Graph.Authentication, Microsoft.Graph.Groups",
    "",
    `Connect-MgGraph -TenantId '${src}' -Scopes 'Group.Read.All','GroupMember.Read.All'`,
    "$srcGroups = Get-MgGroup -All -Property Id,DisplayName,Description,MailEnabled,SecurityEnabled,GroupTypes,MailNickname,Visibility",
    "$srcGroups | Export-Csv -Path .\\source-groups.csv -NoTypeInformation -Encoding UTF8",
    "$membership = foreach ($g in $srcGroups) {",
    "    Get-MgGroupMember -GroupId $g.Id -All | ForEach-Object {",
    "        [pscustomobject]@{ Group = $g.DisplayName; MemberId = $_.Id; MemberUpn = $_.AdditionalProperties['userPrincipalName'] }",
    "    }",
    "}",
    "$membership | Export-Csv -Path .\\source-group-members.csv -NoTypeInformation -Encoding UTF8",
    "Disconnect-MgGraph",
    "",
    `Connect-MgGraph -TenantId '${tgt}' -Scopes 'Group.ReadWrite.All','Directory.ReadWrite.All','User.Read.All'`,
    "foreach ($g in $srcGroups) {",
    "    $existing = Get-MgGroup -Filter (\"displayName eq '\" + ($g.DisplayName -replace \"'\", \"''\") + \"'\") -ErrorAction SilentlyContinue",
    "    if ($existing) { $targetGroup = $existing } else {",
    "        $body = @{",
    "            DisplayName     = $g.DisplayName",
    "            Description     = $g.Description",
    "            MailEnabled     = [bool]$g.MailEnabled",
    "            MailNickname    = $g.MailNickname",
    "            SecurityEnabled = [bool]$g.SecurityEnabled",
    "        }",
    "        if ($g.GroupTypes -contains 'Unified') { $body['GroupTypes'] = @('Unified'); $body['Visibility'] = $g.Visibility }",
    "        $targetGroup = New-MgGroup @body",
    "    }",
    "    $sourceMembers = $membership | Where-Object { $_.Group -eq $g.DisplayName }",
    "    foreach ($m in $sourceMembers) {",
    "        $targetUser = Get-MgUser -UserId $m.MemberUpn -ErrorAction SilentlyContinue",
    "        if (-not $targetUser) { continue }",
    "        try {",
    "            New-MgGroupMember -GroupId $targetGroup.Id -DirectoryObjectId $targetUser.Id -ErrorAction Stop",
    "            Write-Host ('Added ' + $m.MemberUpn + ' to ' + $g.DisplayName)",
    "        } catch {",
    "            Write-Host ('Skipped ' + $m.MemberUpn + ' : ' + $_.Exception.Message)",
    "        }",
    "    }",
    "}",
    "Disconnect-MgGraph",
  ].join("\n");
}

function mailboxScript(project) {
  const src = project.source_azure_tenant_id || "<source-tenant-id>";
  const tgt = project.target_azure_tenant_id || "<target-tenant-id>";
  return [
    "Install-Module ExchangeOnlineManagement -Scope CurrentUser -Force",
    "Import-Module ExchangeOnlineManagement",
    "",
    "# ---- 1. Inventory the source mailboxes ----",
    `Connect-ExchangeOnline -Organization '${src}' -ShowBanner:$false`,
    "Get-Mailbox -ResultSize Unlimited | Select-Object DisplayName,PrimarySmtpAddress,Alias,RecipientTypeDetails,IsMailboxEnabled | Export-Csv .\\source-mailboxes.csv -NoTypeInformation -Encoding UTF8",
    "Get-Mailbox -ResultSize Unlimited | ForEach-Object {",
    "    Get-InboxRule -Mailbox $_.PrimarySmtpAddress | Select-Object @{n = 'Mailbox'; e = { $_.Identity }},Name,Enabled,From,SubjectContainsWords,MoveToFolder,ForwardTo,RedirectTo",
    "} | Export-Csv .\\source-inbox-rules.csv -NoTypeInformation -Encoding UTF8",
    "Disconnect-ExchangeOnline -Confirm:$false",
    "",
    "# ---- 2. Mailbox settings and rules into the target ----",
    `Connect-ExchangeOnline -Organization '${tgt}' -ShowBanner:$false`,
    "Import-Csv .\\source-inbox-rules.csv | ForEach-Object {",
    "    $targetMailbox = $_.Mailbox",
    "    if (-not (Get-Mailbox -Identity $targetMailbox -ErrorAction SilentlyContinue)) { return }",
    "    $params = @{ Mailbox = $targetMailbox; Name = $_.Name; Enabled = [bool]::Parse($_.Enabled) }",
    "    if ($_.From) { $params['From'] = $_.From }",
    "    if ($_.SubjectContainsWords) { $params['SubjectContainsWords'] = $_.SubjectContainsWords }",
    "    if ($_.MoveToFolder) { $params['MoveToFolder'] = $_.MoveToFolder }",
    "    if ($_.ForwardTo) { $params['ForwardTo'] = $_.ForwardTo }",
    "    try { New-InboxRule @params -ErrorAction Stop } catch { Write-Host ('Rule skipped for ' + $targetMailbox + ': ' + $_.Exception.Message) }",
    "}",
    "Disconnect-ExchangeOnline -Confirm:$false",
    "",
    "# ---- 3. Cross-tenant mailbox content move (recommended for full fidelity) ----",
    "# Create the CSV the migration batch expects: EmailAddress,TargetAddress",
    "# EmailAddress = source SMTP, TargetAddress = matching address in the target tenant.",
    "# Run this on the TARGET tenant once the cross-tenant move is approved in both tenants:",
    "#",
    "#   $csv = Get-Content .\\cross-tenant-mailboxes.csv -Raw",
    "#   Replace <target-tenant> with the target tenant's onmicrosoft name (contoso.onmicrosoft.com).",
    "#   New-MigrationBatch -Name 'TC-CrossTenant' -CSVData ([System.Text.Encoding]::UTF8.GetBytes($csv)) -TargetDeliveryDomain '<target-tenant>.mail.onmicrosoft.com' -AutoStart",
    "#   Get-MigrationBatch | Get-MigrationUser | Get-MigrationUserStatistics | Export-Csv .\\mailbox-migration-results.csv -NoTypeInformation",
  ].join("\n");
}

function sharepointScript(project) {
  const src = project.source_azure_tenant_id || "<source-tenant-id>";
  const tgt = project.target_azure_tenant_id || "<target-tenant-id>";
  return [
    "Install-Module PnP.PowerShell -Scope CurrentUser -Force",
    "Import-Module PnP.PowerShell",
    "",
    "# ---- 1. Inventory the source site collection ----",
    "Connect-PnPOnline -Url 'https://<source-tenant>.sharepoint.com/sites/<site>' -Interactive",
    "$site = Get-PnPSite -Includes Title,Url,RootWeb",
    "$lists = Get-PnPList | Where-Object { -not $_.Hidden }",
    "$lists | Select-Object Title,BaseTemplate,ItemCount,HasUniqueRoleAssignments | Export-Csv .\\source-lists.csv -NoTypeInformation -Encoding UTF8",
    "foreach ($list in $lists) {",
    "    Get-PnPField -List $list | Select-Object @{n = 'List'; e = { $list.Title }},InternalName,TypeAsString,Required | Export-Csv -Path .\\source-fields.csv -Append -NoTypeInformation -Encoding UTF8",
    "    Get-PnPListItem -List $list -PageSize 500 | ForEach-Object {",
    "        [pscustomobject]@{",
    "            List       = $list.Title",
    "            Id         = $_.Id",
    "            FileLeafRef = $_.FieldValues['FileLeafRef']",
    "            Modified   = $_.FieldValues['Modified']",
    "            Fields     = ($_.FieldValues | ConvertTo-Json -Compress -Depth 4)",
    "        }",
    "    } | Export-Csv -Path .\\source-list-items.csv -Append -NoTypeInformation -Encoding UTF8",
    "}",
    "",
    "# ---- 2. Permissions and version history (CSOM) ----",
    "Add-Type -Path ([System.Reflection.Assembly]::LoadWithPartialName('Microsoft.SharePoint.Client').Location)",
    "$ctx = Get-PnPContext",
    "$web = $ctx.Web",
    "$ctx.Load($web.RoleAssignments)",
    "$ctx.ExecuteQuery()",
    "foreach ($ra in $web.RoleAssignments) {",
    "    $ctx.Load($ra.Member); $ctx.Load($ra.RoleDefinitionBindings)",
    "    $ctx.ExecuteQuery()",
    "    [pscustomobject]@{ Principal = $ra.Member.Title; Roles = ($ra.RoleDefinitionBindings.Name -join ',') }",
    "} | Export-Csv .\\source-permissions.csv -NoTypeInformation -Encoding UTF8",
    "",
    "$versions = foreach ($file in (Get-PnPListItem -List Documents -PageSize 500)) {",
    "    $ctx.Load($file.File.Versions)",
    "    $ctx.ExecuteQuery()",
    "    foreach ($v in $file.File.Versions) {",
    "        [pscustomobject]@{ File = $file.FieldValues['FileLeafRef']; Version = $v.VersionLabel; Modified = $v.Created; Size = $v.Size }",
    "    }",
    "}",
    "$versions | Export-Csv .\\source-version-history.csv -NoTypeInformation -Encoding UTF8",
    "",
    "# ---- 3. Recreate lists, metadata and files in the target ----",
    "Connect-PnPOnline -Url 'https://<target-tenant>.sharepoint.com/sites/<site>' -Interactive",
    "Import-Csv .\\source-lists.csv | Where-Object { $_.BaseTemplate -ne '101' } | ForEach-Object {",
    "    if (-not (Get-PnPList -Identity $_.Title -ErrorAction SilentlyContinue)) {",
    "        New-PnPList -Title $_.Title -Template GenericList -OnQuickLaunch",
    "    }",
    "}",
    "Import-Csv .\\source-fields.csv | ForEach-Object {",
    "    if (-not (Get-PnPField -List $_.List -Identity $_.InternalName -ErrorAction SilentlyContinue)) {",
    "        Add-PnPField -List $_.List -InternalName $_.InternalName -DisplayName $_.InternalName -Type $_.TypeAsString -AddToDefaultView -ErrorAction SilentlyContinue",
    "    }",
    "}",
    "",
    "# ---- 4. Version-preserving file copy ----",
    "# The SharePoint Migration API preserves version history and metadata.",
    "# Provision the SPO migration job through the SharePoint admin centre or with:",
    "#   Import-Module Microsoft.Online.SharePoint.PowerShell",
    `#   Connect-SPOService -Url https://<target>-admin.sharepoint.com`,
    "#   New-SPOMigrationPackage / ConvertTo-SPOMigrationTargetedPackage / Submit-SPOMigrationJob",
    "# Migration Manager in the SharePoint admin centre is the supported GUI path for the same API.",
    "Disconnect-PnPOnline",
  ].join("\n");
}

function teamsScript(project) {
  const src = project.source_azure_tenant_id || "<source-tenant-id>";
  const tgt = project.target_azure_tenant_id || "<target-tenant-id>";
  return [
    "Install-Module MicrosoftTeams -Scope CurrentUser -Force",
    "Install-Module Microsoft.Graph -Scope CurrentUser -Force -AllowClobber",
    "Import-Module MicrosoftTeams, Microsoft.Graph.Authentication, Microsoft.Graph.Teams",
    "",
    "# ---- 1. Inventory source teams, channels and members ----",
    `Connect-MicrosoftTeams -TenantId '${src}'`,
    "$teams = Get-Team",
    "$teams | Select-Object GroupId,DisplayName,Description,Visibility,Archived | Export-Csv .\\source-teams.csv -NoTypeInformation -Encoding UTF8",
    "$channels = foreach ($t in $teams) {",
    "    Get-TeamChannel -GroupId $t.GroupId | Select-Object @{n = 'Team'; e = { $t.DisplayName }},DisplayName,Description,MembershipType",
    "}",
    "$channels | Export-Csv .\\source-channels.csv -NoTypeInformation -Encoding UTF8",
    "Disconnect-MicrosoftTeams",
    "",
    "# ---- 2. Recreate the teams in the target ----",
    `Connect-MicrosoftTeams -TenantId '${tgt}'`,
    "Import-Csv .\\source-teams.csv | ForEach-Object {",
    "    $team = $_",
    "    $existing = Get-Team | Where-Object { $_.DisplayName -eq $team.DisplayName }",
    "    if (-not $existing) {",
    "        $newTeam = New-Team -DisplayName $team.DisplayName -Description $team.Description -Visibility $team.Visibility",
    "        Import-Csv .\\source-channels.csv | Where-Object { $_.Team -eq $team.DisplayName } | ForEach-Object {",
    "            if ($_.MembershipType -eq 'Standard') { New-TeamChannel -GroupId $newTeam.GroupId -DisplayName $_.DisplayName -Description $_.Description }",
    "        }",
    "    }",
    "}",
    "Disconnect-MicrosoftTeams",
    "",
    "# ---- 3. Channel message history (Teams Export API) ----",
    "# Requires Teamwork.Migrate.All application permission, consented in BOTH tenants.",
    `Connect-MgGraph -TenantId '${src}' -Scopes 'ChannelMessage.Read.All','Team.ReadBasic.All'`,
    "$teamId = (Get-MgTeam | Select-Object -First 1).Id",
    "$channelId = (Get-MgTeamChannel -TeamId $teamId | Select-Object -First 1).Id",
    "$messages = Get-MgTeamChannelMessage -TeamId $teamId -ChannelId $channelId -All",
    "$messages | Select-Object Id,CreatedDateTime,From,Body | Export-Csv .\\source-channel-messages.csv -NoTypeInformation -Encoding UTF8",
    "Disconnect-MgGraph",
    "# Import with the migration endpoint: POST /teams/{team-id}/channels/{channel-id}/messages",
    "# with 'migrationMode' enabled on the target team, using the Teamwork.Migrate.All app permission.",
  ].join("\n");
}

export function buildPowershell(workload, project) {
  const head = header(workload, project);
  const body = (() => {
    switch (workload) {
      case "aad_user":
        return userScript(project);
      case "aad_group":
        return groupScript(project);
      case "exchange_mailbox":
        return mailboxScript(project);
      case "sharepoint_site":
        return sharepointScript(project);
      case "teams":
        return teamsScript(project);
      default:
        return "# Unknown workload";
    }
  })();
  return `${head}${body}\n`;
}