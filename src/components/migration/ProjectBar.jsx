import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, ShieldCheck, Loader2, ArrowRightLeft } from "lucide-react";
import ProjectDialog from "./ProjectDialog";

export default function ProjectBar({ projects, project, select, tenants, onChanged }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [assessing, setAssessing] = useState(false);
  const [result, setResult] = useState(null);

  const assess = async () => {
    if (!project) return;
    setAssessing(true);
    setResult(null);
    try {
      const res = await base44.functions.invoke("migrationEngine", {
        action: "assess",
        project_id: project.id,
      });
      const findings = res.data?.findings || [];
      setResult({
        failed: findings.filter((f) => !f.ok).length,
        total: findings.length,
      });
      onChanged?.();
    } catch (e) {
      setResult({ error: e.message });
    } finally {
      setAssessing(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 mb-5">
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="flex items-center gap-2 shrink-0">
          <ArrowRightLeft className="h-4 w-4 text-primary" />
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Project</span>
        </div>

        <div className="flex-1 min-w-0">
          {projects.length > 0 ? (
            <Select value={project?.id || ""} onValueChange={select}>
              <SelectTrigger className="w-full sm:max-w-md">
                <SelectValue placeholder="Select a migration project" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-sm text-slate-500">
              No migration project yet — create one to bind a source tenant to a target tenant.
            </p>
          )}
        </div>

        {project && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Badge variant="outline" className="font-normal">{project.source_tenant_name || "source"}</Badge>
            <span>→</span>
            <Badge variant="outline" className="font-normal">{project.target_tenant_name || "target"}</Badge>
          </div>
        )}

        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={assess} disabled={!project || assessing} className="gap-2">
            {assessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Assess readiness
          </Button>
          <Button size="sm" onClick={() => setDialogOpen(true)} className="gap-2">
            <Plus className="h-3.5 w-3.5" />
            New project
          </Button>
        </div>
      </div>

      {result && !result.error && (
        <p className="mt-3 text-xs text-slate-500">
          Assessment complete: {result.total} checks, {result.failed} need attention. Findings are on the
          Migration Reporting page.
        </p>
      )}
      {result?.error && <p className="mt-3 text-xs text-red-600">{result.error}</p>}

      <ProjectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        tenants={tenants}
        onCreated={() => onChanged?.()}
      />
    </div>
  );
}