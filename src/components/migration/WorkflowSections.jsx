import React, { useState } from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Loader2, Play, ArrowRight, Users, Mail, Globe } from "lucide-react";

const MAX_ROUNDS = 12;

// Primary workflows, each with the workloads that run under it. Every subtask
// can be run on its own; the section button runs them in this order, which is
// why users come before groups.
const SECTIONS = [
  {
    key: "identity",
    title: "Azure AD identity",
    description: "Accounts and groups created in the target tenant. Users always run before groups.",
    icon: Users,
    subtasks: [
      { workload: "aad_user", label: "Users", hint: "Accounts, hybrid immutable ID, temporary passwords", to: "/MigrationIdentity" },
      { workload: "aad_group", label: "Groups", hint: "Security and Microsoft 365 groups, membership", to: "/MigrationIdentity?tab=groups" },
    ],
  },
  {
    key: "exchange",
    title: "Exchange Online",
    description: "Mailbox content copied over Graph, with large mailboxes routed to a cross-tenant move.",
    icon: Mail,
    subtasks: [
      { workload: "exchange_mailbox", label: "Mailboxes", hint: "Settings, inbox rules, folders, messages, attachments", to: "/MigrationMailbox" },
    ],
  },
  {
    key: "content",
    title: "SharePoint & Teams",
    description: "Site and team structure rebuilt in the target tenant.",
    icon: Globe,
    subtasks: [
      { workload: "sharepoint_site", label: "SharePoint sites", hint: "Sites, libraries, lists, permissions", to: "/MigrationSharePoint" },
      { workload: "teams", label: "Microsoft Teams", hint: "Teams, channels, members", to: "/MigrationSharePoint?tab=teams" },
    ],
  },
];

const RUNNABLE = ["pending", "failed", "needs_review"];

export default function WorkflowSections({ projectId, totals = [], completed = [], pending = [], onRan }) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState({});
  const [error, setError] = useState("");

  const countOf = (rows, workload) => rows
    .filter((row) => row.workload === workload)
    .reduce((sum, row) => sum + (row.count || 0), 0);

  const loadRunnable = async (workload) => {
    const page = await base44.entities.MigrationTask.filter(
      { project_id: projectId, workload, status: { $in: RUNNABLE } },
      { limit: 200 },
    );
    return (page.items || []).map((task) => ({ source_id: task.source_id, name: task.item_name, identifier: task.identifier }));
  };

  const runWorkload = async (workload) => {
    let queue = await loadRunnable(workload);
    if (!queue.length) return { processed: 0, remaining: 0, empty: true };
    let processed = 0;
    for (let round = 0; round < MAX_ROUNDS && queue.length; round++) {
      const res = await base44.functions.invoke("migrationEngine", {
        action: "run",
        project_id: projectId,
        workload,
        items: queue,
      });
      if (res.data?.error) throw new Error(res.data.error);
      processed += res.data?.processed?.length || 0;
      queue = res.data?.remaining || [];
    }
    return { processed, remaining: queue.length };
  };

  const runSubtask = async (workload, label) => {
    setBusy(workload);
    setError("");
    setNote((current) => ({ ...current, [workload]: "" }));
    try {
      const result = await runWorkload(workload);
      setNote((current) => ({
        ...current,
        [workload]: result.empty
          ? `No ${label.toLowerCase()} waiting to run. Discover items from the workload page first.`
          : `${result.processed} ${label.toLowerCase()} item(s) processed${result.remaining ? `, ${result.remaining} still queued — run again to continue` : ""}.`,
      }));
      await onRan?.();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setBusy("");
    }
  };

  const runSection = async (section) => {
    setBusy(section.key);
    setError("");
    setNote((current) => ({ ...current, [section.key]: "" }));
    try {
      const parts = [];
      for (const subtask of section.subtasks) {
        const result = await runWorkload(subtask.workload);
        if (result.empty) continue;
        parts.push(`${subtask.label}: ${result.processed} processed${result.remaining ? ` (${result.remaining} queued)` : ""}`);
      }
      setNote((current) => ({
        ...current,
        [section.key]: parts.length ? parts.join(" · ") : "Nothing waiting in this section. Discover items from the workload pages first.",
      }));
      await onRan?.();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setBusy("");
    }
  };

  if (!projectId) return null;

  return (
    <div className="space-y-4 mb-6">
      {error && <p role="alert" className="text-sm text-destructive border border-destructive/30 rounded-lg p-3">{error}</p>}

      {SECTIONS.map((section) => {
        const sectionRunnable = section.subtasks.reduce((sum, subtask) => sum + countOf(pending, subtask.workload), 0);
        return (
          <section key={section.key} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-start gap-3 border-b border-slate-100 p-4">
              <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                <section.icon className="h-5 w-5 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <h2 className="text-sm font-semibold text-slate-800">{section.title}</h2>
                <p className="text-xs text-slate-500 mt-0.5">{section.description}</p>
              </div>
              <Button
                size="sm"
                onClick={() => runSection(section)}
                disabled={!!busy || !sectionRunnable}
                title={sectionRunnable ? "Run every subtask in this section, in order" : "Nothing pending in this section"}
              >
                {busy === section.key ? <Loader2 className="animate-spin" /> : <Play />}Run section ({sectionRunnable})
              </Button>
            </div>

            <div className="divide-y divide-slate-100">
              {section.subtasks.map((subtask) => {
                const total = countOf(totals, subtask.workload);
                const done = countOf(completed, subtask.workload);
                const runnable = countOf(pending, subtask.workload);
                return (
                  <div key={subtask.workload} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-800">{subtask.label}</p>
                      <p className="text-xs text-slate-500">{subtask.hint}</p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {done} of {total} task(s) completed{runnable ? ` · ${runnable} ready to run` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => runSubtask(subtask.workload, subtask.label)}
                        disabled={!!busy || !runnable}
                        title={runnable ? `Run ${runnable} pending ${subtask.label.toLowerCase()} item(s)` : "Nothing pending"}
                      >
                        {busy === subtask.workload ? <Loader2 className="animate-spin" /> : <Play />}Run ({runnable})
                      </Button>
                      <Button variant="ghost" size="sm" asChild>
                        <Link to={`${subtask.to}${subtask.to.includes("?") ? "&" : "?"}project=${encodeURIComponent(projectId)}`}>
                          Open <ArrowRight />
                        </Link>
                      </Button>
                    </div>
                    {note[subtask.workload] && (
                      <p role="status" className="w-full text-xs text-slate-600 bg-slate-50 rounded-md px-2 py-1">{note[subtask.workload]}</p>
                    )}
                  </div>
                );
              })}
            </div>

            {note[section.key] && (
              <p role="status" className="border-t border-slate-100 bg-slate-50 px-4 py-2 text-xs text-slate-600">{note[section.key]}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}