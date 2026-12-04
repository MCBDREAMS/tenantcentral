import React, { useState, useEffect, useMemo } from "react";
import { Activity, ArrowRightLeft, Check, ChevronsRight, Plug, Server, Terminal } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useRbac } from "@/components/shared/useRbac";
import PageHeader from "@/components/shared/PageHeader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import SourceConnectionFlow from "@/components/migration/SourceConnectionFlow";
import MigrationSourcePicker from "@/components/migration/MigrationSourcePicker";
import MigrationAccountsStep from "@/components/migration/MigrationAccountsStep";
import MigrationMailboxScope from "@/components/migration/MigrationMailboxScope";
import MigrationTargetMatching from "@/components/migration/MigrationTargetMatching";
import MigrationSettingsStep, { EMPTY_RUN_SETTINGS, validateRunSettings } from "@/components/migration/MigrationSettingsStep";
import MigrationMapping from "@/components/migration/MigrationMapping";
import MigrationCopySettings from "@/components/migration/MigrationCopySettings";
import MigrationRunConsole from "@/components/migration/MigrationRunConsole";
import MigrationLiveDashboard from "@/components/migration/MigrationLiveDashboard";
import EwsMailboxJobs from "@/components/migration/EwsMailboxJobs";
import OnPremAgentPicker from "@/components/migration/OnPremAgentPicker";
import OnPremSourceStep from "@/components/migration/OnPremSourceStep";
import OnPremAccountsStep from "@/components/migration/OnPremAccountsStep";
import PowerShellConsole from "@/components/migration/PowerShellConsole";

const WORKLOADS = [
  { id: "mailboxes", label: "Exchange Mailboxes", kind: "users", note: "Identity + mailbox (body via Exchange move request)" },
  { id: "chats", label: "Teams Chats", kind: "chats", note: "1:1 and group chats, chosen per conversation" },
  { id: "onedrive", label: "OneDrive Drives", kind: "onedrive", note: "Files copied live via Graph" },
  { id: "sharepoint", label: "SharePoint Sites", kind: "sharepoint", note: "Group-connected site + files copied live" },
  { id: "teams", label: "Teams (channels)", kind: "teams", note: "Team, channels, channel messages (best-effort)" },
  { id: "groups", label: "Users & Groups", kind: "groups", note: "Identities created in target" },
];

// An on-premises source only carries directory objects: the agent scans AD, not mail or files.
const ONPREM_WORKLOADS = [
  { id: "mailboxes", label: "AD accounts (identities)", kind: "users", note: "Created in the target with ObjectGUID as ImmutableID" },
  { id: "groups", label: "AD groups", kind: "groups", note: "Security groups from the memberships in the agent scan" },
];

const M365_WORKLOADS = ["mailboxes", "chats", "onedrive", "sharepoint", "teams", "groups"];

const STEPS = [
  "Scope", "Select Source", "Accounts & Domains", "Mailboxes",
  "Target Matching", "Migration Settings", "Map & Replace", "Copy Settings", "Run & Report",
];

const EMPTY_MAILBOX_SCOPE = { mode: "all_o365_mailboxes", include: [], exclude: [], includePublicFolders: false };

export default function ShareGateConsole() {
  const { rbac, filterTenants } = useRbac();
  const [allTenants, setAllTenants] = useState([]);
  // Automatic source connections (sourceConnection service) + a reload counter shared with the
  // connect flow. Declared before the fetch effect below, which depends on the counter.
  const [connections, setConnections] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);

  // Fetch the tenant list exactly ONCE per reload. RBAC scoping is derived below with useMemo,
  // so a re-render can never re-trigger the fetch (that previously caused a re-render loop).
  // A new automatic source connection reloads both lists (reloadKey).
  useEffect(() => {
    let cancelled = false;
    base44.entities.Tenant.list()
      .then((t) => { if (!cancelled) setAllTenants(t || []); })
      .catch(() => { if (!cancelled) setAllTenants([]); });
    base44.functions.invoke("sourceConnection", { action: "list" })
      .then((res) => { if (!cancelled) setConnections(res.data?.connections || []); })
      .catch(() => { if (!cancelled) setConnections([]); });
    return () => { cancelled = true; };
  }, [reloadKey]);

  // RBAC-scoped tenant list (source AND target are chosen from tenants this user may manage).
  const tenants = useMemo(() => filterTenants(allTenants) || [], [allTenants, rbac]);

  const [view, setView] = useState("wizard"); // "wizard" | "report" | "ps" — the PS session keeps its transcript
  const [step, setStep] = useState(0);
  const [sourceMode, setSourceMode] = useState("m365"); // "m365" | "onprem"
  const [onpremScan, setOnpremScan] = useState(null); // AdAgentScan summary chosen as the source
  const [sourceTenantId, setSourceTenantId] = useState("");
  const [targetTenantId, setTargetTenantId] = useState("");
  const [workloads, setWorkloads] = useState(M365_WORKLOADS);
  const [incremental, setIncremental] = useState(true);
  const [selection, setSelection] = useState({}); // content objects: {workload: [objects]}
  const [userConfig, setUserConfig] = useState({}); // per-account selection, mode, domain, mailbox options
  const [chatConfig, setChatConfig] = useState({}); // per-chat selection
  const [domains, setDomains] = useState([]); // verified domains of the TARGET tenant
  const [groupMapping, setGroupMapping] = useState([]);
  const [principalRules, setPrincipalRules] = useState([]);
  const [copySettings, setCopySettings] = useState({
    usageLocation: "US", assignLicense: false, targetSkuId: "",
    permissions: true, versionHistory: false, metadata: true,
    maxFilesPerRun: 30, folderDepth: 2, maxChannelsPerRun: 10, includeTeamChats: true,
    maxChatMessagesPerRun: 25, requireAllMembersMapped: false,
  });
  const [batchId, setBatchId] = useState(null);
  // Screen 7 — which mailboxes are copied (include) and which are deliberately left behind.
  const [mailboxScope, setMailboxScope] = useState(EMPTY_MAILBOX_SCOPE);
  const [mailboxCount, setMailboxCount] = useState(0);
  // Screen 8 resolved pairs (source SMTP → target SMTP) and Screen 9's three settings.
  const [targetMappings, setTargetMappings] = useState({});
  const [unresolvedMappings, setUnresolvedMappings] = useState(0);
  const [runSettings, setRunSettings] = useState(EMPTY_RUN_SETTINGS);

  // Connect dialog + the hand-off to the next wizard step.
  const [showConnect, setShowConnect] = useState(false);
  const [pendingSourceId, setPendingSourceId] = useState(null);

  const sourceTenant = tenants.find((t) => t.tenant_id === sourceTenantId);
  const targetTenant = tenants.find((t) => t.tenant_id === targetTenantId);
  const sourceConnection = connections.find((c) => c.azure_tenant_id === sourceTenantId);

  // Hand-off from the connection flow: move on only once the new tenant is in the list.
  useEffect(() => {
    if (pendingSourceId && tenants.some((t) => t.tenant_id === pendingSourceId)) {
      setStep(1);
      setPendingSourceId(null);
    }
  }, [tenants, pendingSourceId]);

  // Target verified domains power the per-account domain picker.
  useEffect(() => {
    if (!targetTenantId) { setDomains([]); return; }
    let cancelled = false;
    base44.functions.invoke("migrationEngine", { action: "list_domains", target_azure_tenant_id: targetTenantId })
      .then((res) => { if (!cancelled) setDomains(res.data?.domains || []); })
      .catch(() => { if (!cancelled) setDomains([]); });
    return () => { cancelled = true; };
  }, [targetTenantId]);

  const toggleWorkload = (id) => setWorkloads((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));

  // Switching source type invalidates everything chosen for the previous source — the account
  // rows and object selections belong to one source, so they are dropped rather than mixed.
  const switchSource = (mode) => {
    if (mode === sourceMode) return;
    setSourceMode(mode);
    setWorkloads(mode === "onprem" ? ONPREM_WORKLOADS.map((w) => w.id) : M365_WORKLOADS);
    setSelection({});
    setUserConfig({});
    setChatConfig({});
    setGroupMapping([]);
    setBatchId(null);
    setMailboxScope(EMPTY_MAILBOX_SCOPE);
    setMailboxCount(0);
    setTargetMappings({});
    setUnresolvedMappings(0);
    setRunSettings(EMPTY_RUN_SETTINGS);
  };

  const onpremLabel = onpremScan
    ? `${onpremScan.domain}${onpremScan.hostname ? ` (${onpremScan.hostname})` : ""}`
    : "";

  // Screen 7's include − exclude set decides which mailboxes are actually copied; the account
  // rows still decide identities, so the two never disagree.
  const mailboxAllowed = (mail) => {
    const smtp = String(mail || "").toLowerCase();
    if (!smtp) return false;
    if (mailboxScope.exclude.some((s) => String(s).toLowerCase() === smtp)) return false;
    if (mailboxScope.mode === "specific") {
      return mailboxScope.include.some((s) => String(s).toLowerCase() === smtp);
    }
    return true;
  };

  // The accounts step is the single source of truth for users: mapping rows (and therefore
  // the migration payload) are derived from it, so mode and domain always match what was picked.
  const userMapping = useMemo(() => Object.values(userConfig)
    .filter((u) => u.selected && u.mode !== "skip")
    .map((u) => ({
      sourceId: u.id,
      sourceUpn: u.upn,
      sourceMail: u.mail,
      sourceName: u.displayName,
      action: u.mode === "migrate" ? "map" : "create",
      targetUpn: u.localPart && u.domain ? `${u.localPart}@${u.domain}` : u.upn,
      targetDomain: u.domain,
      mailbox: u.includeMailbox && u.mail && mailboxAllowed(u.mail) ? u.mailbox : null,
    })), [userConfig, mailboxScope]);

  // Edits made on the mapping step (action / target UPN) are written back to the account rows.
  const setUserMapping = (next) => setUserConfig((prev) => {
    const byUpn = new Map(Object.values(prev).map((u) => [u.upn, u]));
    const copy = { ...prev };
    (next || []).forEach((m) => {
      const u = byUpn.get(m.sourceUpn);
      if (!u) return;
      const [localPart, domain] = String(m.targetUpn || "").split("@");
      copy[u.id] = {
        ...u,
        mode: m.action === "map" ? "migrate" : m.action === "skip" ? "skip" : "create",
        selected: m.action === "skip" ? false : true,
        localPart: localPart || u.localPart,
        domain: domain || u.domain,
      };
    });
    return copy;
  });

  const pickerWorkloads = workloads.filter((w) => w !== "mailboxes" && w !== "chats");
  const accountsSelected = Object.values(userConfig).some((u) => u.selected && u.mode !== "skip");
  const chatsSelected = Object.values(chatConfig).some((c) => c.selected);

  const canNext =
    step === 0 ? (sourceMode === "onprem"
        ? !!onpremScan?.id && !!targetTenantId && workloads.length > 0
        : !!sourceTenantId && !!targetTenantId && sourceTenantId !== targetTenantId && workloads.length > 0)
    : step === 1 ? (sourceMode === "onprem"
        ? !!onpremScan?.id
        : pickerWorkloads.length === 0 || Object.values(selection).some((arr) => arr && arr.length > 0))
    : step === 2 ? accountsSelected || chatsSelected ||
        Object.values(selection).some((arr) => arr && arr.length > 0) ||
        (!workloads.includes("mailboxes") && !workloads.includes("chats") && !workloads.includes("groups"))
    : step === 3 ? (sourceMode === "onprem" || !workloads.includes("mailboxes") || mailboxCount > 0)
    : step === 4 ? (sourceMode === "onprem" || !workloads.includes("mailboxes") || unresolvedMappings === 0)
    : step === 5 ? validateRunSettings(runSettings).valid
    : step === 6 ? userMapping.length > 0 || groupMapping.length > 0 || chatsSelected
    : true;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Tenant-to-Tenant Migration"
        subtitle="Live migration console — tenant-to-tenant or on-premises AD to Microsoft 365"
        icon={ArrowRightLeft}
      />

      {/* Wizard / PowerShell session */}
      <div className="inline-flex rounded-lg border overflow-hidden mb-6">
        <button
          onClick={() => setView("wizard")}
          className={`px-3 py-1.5 text-sm flex items-center gap-1.5 ${
            view === "wizard" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"
          }`}
        >
          <ArrowRightLeft className="h-3.5 w-3.5" />Migration console
        </button>
        <button
          onClick={() => setView("report")}
          className={`px-3 py-1.5 text-sm border-l flex items-center gap-1.5 ${
            view === "report" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"
          }`}
        >
          <Activity className="h-3.5 w-3.5" />Run &amp; Report
        </button>
        <button
          onClick={() => setView("ps")}
          className={`px-3 py-1.5 text-sm border-l flex items-center gap-1.5 ${
            view === "ps" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"
          }`}
        >
          <Terminal className="h-3.5 w-3.5" />PowerShell session
        </button>
      </div>

      <div className={view === "wizard" ? "" : "hidden"}>
      {/* Stepper */}
      <div className="flex items-center gap-1 mb-6 overflow-x-auto pb-1">
        {STEPS.map((s, i) => (
          <div key={s} className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => i < step && setStep(i)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm border transition-colors ${
                i === step ? "bg-primary text-primary-foreground border-primary"
                : i < step ? "bg-primary/10 text-primary border-primary/30 cursor-pointer"
                : "bg-card text-muted-foreground border-border"
              }`}
            >
              <span className={`h-5 w-5 rounded-full flex items-center justify-center text-xs ${i === step ? "bg-primary-foreground/20" : i < step ? "bg-primary text-white" : "bg-muted"}`}>
                {i < step ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              {s}
            </button>
            {i < STEPS.length - 1 && <ChevronsRight className="h-3 w-3 text-muted-foreground" />}
          </div>
        ))}
      </div>

      {/* Step 0 — Scope */}
      {step === 0 && (
        <div className="bg-card border rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium">Migration source</span>
            <div className="inline-flex rounded-lg border overflow-hidden">
              <button
                type="button"
                onClick={() => switchSource("m365")}
                className={`px-3 py-1.5 text-sm ${sourceMode === "m365" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"}`}
              >
                Microsoft 365 tenant
              </button>
              <button
                type="button"
                onClick={() => switchSource("onprem")}
                className={`px-3 py-1.5 text-sm border-l flex items-center gap-1.5 ${sourceMode === "onprem" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted"}`}
              >
                <Server className="h-3.5 w-3.5" />On-premises server
              </button>
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div>
              {sourceMode === "m365" ? (
                <>
                  <label className="text-sm font-medium">Source tenant</label>
                  <Select value={sourceTenantId} onValueChange={setSourceTenantId}>
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Select source tenant" /></SelectTrigger>
                    <SelectContent>
                      {tenants.map((t) => <SelectItem key={t.id} value={t.tenant_id}>{t.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {sourceTenant && (
                      sourceConnection?.status === "live" ? (
                        <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">
                          Automatic registration · live
                        </Badge>
                      ) : sourceTenant.azure_client_id ? (
                        <Badge className="bg-blue-50 text-blue-700 border-blue-200 text-[10px]">
                          Legacy stored credentials
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px]">No live connection</Badge>
                      )
                    )}
                    <Button variant="link" size="sm" className="h-6 px-0 text-xs" onClick={() => setShowConnect(true)}>
                      <Plug className="h-3.5 w-3.5 mr-1" />Connect a new tenant
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <label className="text-sm font-medium">On-premises server (AD agent)</label>
                  <div className="mt-1"><OnPremAgentPicker scanId={onpremScan?.id || ""} onSelect={setOnpremScan} /></div>
                </>
              )}
            </div>
            <div>
              <label className="text-sm font-medium">Target tenant</label>
              <Select value={targetTenantId} onValueChange={setTargetTenantId}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select target tenant" /></SelectTrigger>
                <SelectContent>
                  {tenants.map((t) => <SelectItem key={t.id} value={t.tenant_id}>{t.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {sourceMode === "m365" && sourceTenantId && targetTenantId && sourceTenantId === targetTenantId && (
            <p className="text-sm text-destructive">Source and target tenants must be different.</p>
          )}
          {sourceMode === "m365" && (
            <p className="text-xs text-muted-foreground">
              New source tenants are registered automatically with the tenant's Global Administrator consent — no
              client secret is entered. Connections created earlier keep the credentials already stored on their
              tenant record.
            </p>
          )}
          <div>
            <label className="text-sm font-medium">Workloads to migrate</label>
            <div className="grid md:grid-cols-2 gap-2 mt-2">
              {(sourceMode === "onprem" ? ONPREM_WORKLOADS : WORKLOADS).map((w) => (
                <label key={w.id} className="flex items-start gap-3 p-3 border rounded-lg hover:bg-muted/40 cursor-pointer">
                  <Checkbox checked={workloads.includes(w.id)} onCheckedChange={() => toggleWorkload(w.id)} />
                  <div>
                    <div className="text-sm font-medium">{w.label}</div>
                    <div className="text-xs text-muted-foreground">{w.note}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={incremental} onCheckedChange={setIncremental} />
            Enable incremental sync (re-run to copy new/changed content until cutover)
          </label>
        </div>
      )}

      {/* Step 1 — Select source content objects */}
      {step === 1 && sourceMode === "onprem" && <OnPremSourceStep scan={onpremScan} />}
      {step === 1 && sourceMode === "m365" && sourceTenant && (
        pickerWorkloads.length === 0 ? (
          <div className="bg-card border rounded-xl p-5 text-sm text-muted-foreground">
            No file, site or team content is in scope — continue to accounts &amp; domains.
          </div>
        ) : (
          <MigrationSourcePicker
            sourceTenant={sourceTenant}
            workloads={pickerWorkloads}
            selection={selection}
            setSelection={setSelection}
          />
        )
      )}

      {/* Step 2 — Per-account selection, migrate vs create, target domain, mailboxes & chats */}
      {step === 2 && sourceMode === "onprem" && onpremScan && (
        <OnPremAccountsStep
          scanId={onpremScan.id}
          domains={domains}
          workloads={workloads}
          userConfig={userConfig}
          setUserConfig={setUserConfig}
          selection={selection}
          setSelection={setSelection}
        />
      )}
      {step === 2 && sourceMode === "m365" && sourceTenant && (
        <MigrationAccountsStep
          sourceTenant={sourceTenant}
          domains={domains}
          workloads={workloads}
          userConfig={userConfig}
          setUserConfig={setUserConfig}
          userMapping={userMapping}
          chatConfig={chatConfig}
          setChatConfig={setChatConfig}
        />
      )}

      {/* Step 3 — Migrate / don't migrate mailboxes (live inventory from the source tenant) */}
      {step === 3 && sourceMode === "m365" && sourceTenant && (
        <MigrationMailboxScope
          sourceTenant={sourceTenant}
          scope={mailboxScope}
          setScope={setMailboxScope}
          onEffectiveCount={setMailboxCount}
        />
      )}
      {step === 3 && sourceMode === "onprem" && (
        <div className="bg-card border rounded-xl p-5 text-sm text-muted-foreground">
          An on-premises source carries directory objects only — there are no Exchange Online mailboxes to
          include or exclude. Continue to mapping.
        </div>
      )}

      {/* Step 4 — Target discovery & mailbox matching */}
      {step === 4 && sourceMode === "m365" && sourceTenant && targetTenant && (
        <MigrationTargetMatching
          sourceTenant={sourceTenant}
          targetTenant={targetTenant}
          scope={mailboxScope}
          mappings={targetMappings}
          setMappings={setTargetMappings}
          onUnresolved={setUnresolvedMappings}
        />
      )}
      {step === 4 && sourceMode === "onprem" && (
        <div className="bg-card border rounded-xl p-5 text-sm text-muted-foreground">
          An on-premises source has no Exchange mailboxes to match — the AD identities are created in the target.
        </div>
      )}

      {/* Step 5 — Migration settings: scheduler, time filter, folder filter */}
      {step === 5 && (
        <MigrationSettingsStep settings={runSettings} setSettings={setRunSettings} />
      )}

      {/* Step 6 — Mapping & principal replace */}
      {step === 6 && (
        <MigrationMapping
          sourceTenant={sourceTenant}
          targetTenant={targetTenant}
          selection={selection}
          workloads={workloads}
          userMapping={userMapping}
          setUserMapping={setUserMapping}
          groupMapping={groupMapping}
          setGroupMapping={setGroupMapping}
          principalRules={principalRules}
          setPrincipalRules={setPrincipalRules}
        />
      )}

      {/* Step 7 — Copy settings */}
      {step === 7 && (
        <MigrationCopySettings
          settings={copySettings}
          setSettings={setCopySettings}
          workloads={workloads}
          domains={domains}
        />
      )}

      {/* Step 8 — Run & report */}
      {step === 8 && (
        <MigrationRunConsole
          sourceTenant={sourceTenant}
          targetTenant={targetTenant}
          sourceKind={sourceMode}
          sourceScanId={onpremScan?.id || ""}
          sourceLabel={onpremLabel}
          workloads={workloads}
          selection={selection}
          userConfig={userConfig}
          chatConfig={chatConfig}
          userMapping={userMapping}
          groupMapping={groupMapping}
          principalRules={principalRules}
          copySettings={copySettings}
          mailboxScope={mailboxScope}
          targetMappings={targetMappings}
          runSettings={runSettings}
          incremental={incremental}
          batchId={batchId}
          setBatchId={setBatchId}
        />
      )}

      {/* Footer nav */}
      <div className="flex justify-between mt-6">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
          Back
        </Button>
        {step < STEPS.length - 1 ? (
          <Button disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
            Next <ChevronsRight className="h-4 w-4" />
          </Button>
        ) : (
          <Button variant="outline" onClick={() => setStep(0)}>Start a new batch</Button>
        )}
      </div>
      </div>

      {/* Automatic source connection — the only credential path for a new source tenant */}
      <Dialog open={showConnect} onOpenChange={setShowConnect}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plug className="h-5 w-5 text-primary" />
              Connect a Microsoft 365 source tenant
            </DialogTitle>
          </DialogHeader>
          <SourceConnectionFlow
            onCancel={() => setShowConnect(false)}
            onConnected={(result) => {
              setShowConnect(false);
              setSourceTenantId(result.azureTenantId);
              setPendingSourceId(result.azureTenantId);
              setReloadKey((k) => k + 1);
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Run & Report tab — history and live progress without walking the wizard steps */}
      {view === "report" && (
      <div>
        <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
          <p className="text-sm text-muted-foreground">
            Every migration run — previous and current — with status, timestamps and errors. Open one to watch its
            live progress; no wizard steps required.
          </p>
          <Button variant="outline" onClick={() => { setView("wizard"); setStep(0); }}>
            <ArrowRightLeft className="h-4 w-4 mr-2" />Start new migration
          </Button>
        </div>
        <MigrationLiveDashboard />
        {/* Mailbox content runs on the external tc-migrate tool — its runs are listed here too. */}
        <div className="mt-4">
          <EwsMailboxJobs />
        </div>
      </div>
      )}

      <div className={view === "ps" ? "" : "hidden"}>
        <PowerShellConsole sourceTenant={sourceTenant} targetTenant={targetTenant} />
      </div>
    </div>
  );
}