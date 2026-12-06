import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Users, Mail, Globe, MessageSquare, BarChart2, ArrowRight, ShieldCheck, AlertCircle, ArrowRightLeft } from "lucide-react";
import PageHeader from "@/components/shared/PageHeader";
import ProjectBar from "@/components/migration/ProjectBar";
import TenantConsentPanel from "@/components/migration/TenantConsentPanel";
import useMigrationProject from "@/hooks/useMigrationProject";
import { WORKLOAD_LABELS } from "@/components/migration/taskStatus";

const WORKLOAD_CARDS = [
  {
    key: "aad_user",
    title: "Azure AD users & groups",
    description: "Users, security and Microsoft 365 groups, membership, hybrid immutable IDs.",
    icon: Users,
    to: "/MigrationIdentity",
  },
  {
    key: "exchange_mailbox",
    title: "Exchange 365 mailboxes",
    description: "Mailbox settings, inbox rules, folders, messages and attachments.",
    icon: Mail,
    to: "/MigrationMailbox",
  },
  {
    key: "sharepoint_site",
    title: "SharePoint sites",
    description: "Sites, document libraries, lists, metadata, permissions, Teams-backed sites.",
    icon: Globe,
    to: "/MigrationSharePoint",
  },
  {
    key: "teams",
    title: "Microsoft Teams",
    description: "Teams, channels and membership structure in the target tenant.",
    icon: MessageSquare,
    to: "/MigrationSharePoint",
  },
];

export default function MigrationHub({ tenants = [] }) {
  const { projects, project, projectId, select, loading, reload } = useMigrationProject();
  const [tasks, setTasks] = useState([]);

  useEffect(() => {
    if (!projectId) {
      setTasks([]);
      return;
    }
    base44.entities.MigrationTask.filter({ project_id: projectId }, { limit: 200 }).then((page) =>
      setTasks(page.items || []),
    );
  }, [projectId, projects]);

  const findings = (() => {
    if (!project?.assessment_report) return [];
    try {
      const parsed = JSON.parse(project.assessment_report);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  const completed = tasks.filter((t) => t.status === "completed").length;
  const attention = tasks.filter((t) => t.status === "failed" || t.status === "needs_review").length;
  const objects = tasks.reduce((sum, t) => sum + (Number(t.items_migrated) || 0), 0);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <PageHeader
        title="Migration"
        subtitle="Cross-tenant migration workspace — Azure AD, Exchange Online, SharePoint and Teams"
        icon={ArrowRightLeft}
      />

      <ProjectBar projects={projects} project={project} select={select} tenants={tenants} onChanged={reload} />

      <TenantConsentPanel project={project} onChanged={reload} />

      {!loading && !project && (
        <div className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-4 mb-5">
          Start by creating a project. Each project pairs one source tenant with one target tenant and keeps its
          own discovery, migration tasks and incremental sync history.
        </div>
      )}

      {project && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
            {[
              { label: "Tasks", value: tasks.length },
              { label: "Completed", value: completed },
              { label: "Objects copied", value: objects },
              { label: "Needs attention", value: attention },
            ].map((kpi) => (
              <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xl font-bold text-slate-800 leading-tight">{kpi.value}</p>
                <p className="text-xs text-slate-500">{kpi.label}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-6">
            {WORKLOAD_CARDS.map((card) => {
              const related = tasks.filter((t) =>
                card.key === "aad_user" ? t.workload === "aad_user" || t.workload === "aad_group" : t.workload === card.key,
              );
              const done = related.filter((t) => t.status === "completed").length;
              return (
                <Link
                  key={card.key}
                  to={card.to}
                  className="group bg-white border border-slate-200 rounded-xl p-4 hover:border-primary/40 hover:shadow-sm transition-all"
                >
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                      <card.icon className="h-5 w-5 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-800">{card.title}</h3>
                        <ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-primary transition-colors" />
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">{card.description}</p>
                      <p className="text-[11px] text-slate-400 mt-2">
                        {done} of {related.length} task(s) completed
                      </p>
                    </div>
                  </div>
                </Link>
              );
            })}
            <Link
              to="/MigrationReports"
              className="group bg-slate-900 text-white rounded-xl p-4 hover:bg-slate-800 transition-colors"
            >
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                  <BarChart2 className="h-5 w-5 text-white" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">Migration reporting</h3>
                    <ArrowRight className="h-4 w-4 text-white/40 group-hover:text-white transition-colors" />
                  </div>
                  <p className="text-xs text-white/70 mt-0.5">
                    Per-workload progress, failures, incremental sync history and CSV export.
                  </p>
                </div>
              </div>
            </Link>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <ShieldCheck className="h-4 w-4 text-slate-500" />
              <h2 className="text-sm font-semibold text-slate-700">Readiness assessment</h2>
            </div>
            {findings.length === 0 ? (
              <p className="text-xs text-slate-400">
                No assessment recorded. Use “Assess readiness” to check source and target connectivity and the
                Graph permissions each workload needs.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {findings.map((finding, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs">
                    {finding.ok ? (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <span className="text-slate-600">
                      <span className="font-medium text-slate-700">
                        {WORKLOAD_LABELS[finding.workload] || finding.workload} · {finding.check}
                      </span>
                      {" — "}
                      {finding.detail}
                      {finding.recommendation && (
                        <span className="block text-slate-400 mt-0.5">{finding.recommendation}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}