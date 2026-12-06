export const TASK_STATUS = {
  pending: { label: "Pending", className: "bg-slate-100 text-slate-600 border-slate-200" },
  in_progress: { label: "Running", className: "bg-blue-50 text-blue-700 border-blue-200" },
  completed: { label: "Completed", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  failed: { label: "Failed", className: "bg-red-50 text-red-700 border-red-200" },
  skipped: { label: "Skipped", className: "bg-slate-100 text-slate-600 border-slate-200" },
  needs_review: { label: "Needs review", className: "bg-amber-50 text-amber-700 border-amber-200" },
};

export function statusMeta(status) {
  return TASK_STATUS[status] || TASK_STATUS.pending;
}

export const WORKLOAD_LABELS = {
  aad_user: "Azure AD users",
  aad_group: "Azure AD groups",
  exchange_mailbox: "Exchange mailboxes",
  sharepoint_site: "SharePoint sites",
  teams: "Microsoft Teams",
};