import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowRightLeft } from "lucide-react";

const ALL_WORKLOADS = ["aad_user", "aad_group", "exchange_mailbox", "sharepoint_site", "teams"];

export default function ProjectDialog({ open, onOpenChange, tenants = [], onCreated }) {
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [mode, setMode] = useState("full");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [options, setOptions] = useState(tenants);
  const [loadingTenants, setLoadingTenants] = useState(false);

  // Load the tenant list directly so the picker always has options, even when the
  // page receives a scoped (or empty) list from the sidebar.
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadingTenants(true);
    base44.entities.Tenant.list()
      .then((list) => {
        if (!active) return;
        setOptions(
          [...list].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))),
        );
      })
      .catch(() => {
        if (active) setOptions(tenants);
      })
      .finally(() => {
        if (active) setLoadingTenants(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const source = options.find((t) => t.id === sourceId);
  const target = options.find((t) => t.id === targetId);

  const create = async () => {
    setError("");
    if (!name.trim()) return setError("Give the project a name.");
    if (!source?.tenant_id) return setError("Choose a source tenant with an Azure tenant ID.");
    if (!target?.tenant_id) return setError("Choose a target tenant with an Azure tenant ID.");
    if (source.tenant_id === target.tenant_id) return setError("Source and target must be different tenants.");

    setSaving(true);
    try {
      const user = await base44.auth.me().catch(() => null);
      const project = await base44.entities.MigrationProject.create({
        name: name.trim(),
        source_azure_tenant_id: source.tenant_id,
        source_tenant_name: source.name,
        target_azure_tenant_id: target.tenant_id,
        target_tenant_name: target.name,
        workloads: JSON.stringify(ALL_WORKLOADS),
        mode,
        status: "draft",
        created_by_email: user?.email || "",
      });
      setName("");
      setSourceId("");
      setTargetId("");
      onOpenChange(false);
      onCreated?.(project);
    } catch (e) {
      setError(e.message || "Could not create the project.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-primary" />
            New migration project
          </DialogTitle>
          <DialogDescription>
            A project binds one source tenant to one target tenant. Every discovery, migration run and
            incremental sync is recorded against it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="project-name">Project name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoso to Fabrikam - Wave 1"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Source tenant</Label>
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger>
                  <SelectValue placeholder={loadingTenants ? "Loading tenants…" : "Select tenant"} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((t) => (
                    <SelectItem key={t.id} value={t.id} disabled={!t.tenant_id}>
                      {t.domain ? `${t.name} · ${t.domain}` : t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Target tenant</Label>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger>
                  <SelectValue placeholder={loadingTenants ? "Loading tenants…" : "Select tenant"} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((t) => (
                    <SelectItem key={t.id} value={t.id} disabled={!t.tenant_id}>
                      {t.domain ? `${t.name} · ${t.domain}` : t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Default mode</Label>
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="full">Full migration</SelectItem>
                <SelectItem value="incremental">Incremental sync after the first pass</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {!loadingTenants && options.length === 0 && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
              No tenants are registered yet. Add both tenants under Tenants with their Azure tenant ID and app
              registration before creating a project.
            </p>
          )}
          {!loadingTenants && options.length > 0 && options.every((t) => !t.tenant_id) && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
              None of the registered tenants has an Azure tenant ID yet. Add it on the Tenants page so it can be
              selected here.
            </p>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={create} disabled={saving}>
            {saving ? "Creating…" : "Create project"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}