import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Terminal, Copy, Download, Loader2 } from "lucide-react";

export default function PowerShellPanel({ projectId, workload }) {
  const [open, setOpen] = useState(false);
  const [script, setScript] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (script) return;
    setLoading(true);
    try {
      const res = await base44.functions.invoke("migrationEngine", {
        action: "powershell",
        project_id: projectId,
        workload,
      });
      setScript(res.data?.script || "# No script returned");
    } catch (e) {
      setScript(`# Could not generate the runbook: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const copy = async () => {
    await navigator.clipboard.writeText(script);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const download = () => {
    const blob = new Blob([script], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${workload}-migration-runbook.ps1`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-4">
      <Button variant="outline" size="sm" onClick={load} className="gap-2" disabled={!projectId}>
        <Terminal className="h-3.5 w-3.5" />
        {open ? "Hide PowerShell runbook" : "PowerShell / Graph runbook"}
      </Button>

      {open && (
        <div className="mt-3 border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 bg-slate-50 border-b border-slate-200">
            <span className="text-xs font-medium text-slate-600">
              PowerShell 7 · Microsoft.Graph / Exchange Online / PnP.PowerShell
            </span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={copy} disabled={!script} className="gap-1.5 h-7 text-xs">
                <Copy className="h-3 w-3" />
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button variant="ghost" size="sm" onClick={download} disabled={!script} className="gap-1.5 h-7 text-xs">
                <Download className="h-3 w-3" />
                .ps1
              </Button>
            </div>
          </div>
          {loading ? (
            <div className="flex items-center gap-2 p-4 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Generating runbook…
            </div>
          ) : (
            <pre className="p-3 text-[11px] leading-relaxed overflow-auto max-h-96 bg-slate-900 text-slate-100">
              {script}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}