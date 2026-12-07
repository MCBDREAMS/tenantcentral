export function parseLog(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const WARN_PATTERN = /skip|fail|warn|partial|denied|not found/i;

export const LEVEL_META = {
  error: { label: "Error", className: "bg-red-50 text-red-700 border-red-200" },
  warn: { label: "Warning", className: "bg-amber-50 text-amber-700 border-amber-200" },
  info: { label: "Info", className: "bg-slate-100 text-slate-600 border-slate-200" },
};

// One flat log stream entry per recorded step. A task that has never written a
// step still gets a synthetic entry, so every task is visible in the log.
export function flattenEvents(task) {
  const entries = parseLog(task.log);
  const fallbackAt = task.last_sync || task.completed_at || task.updated_date || task.created_date || null;

  const events = entries.map((entry, index) => {
    const error = entry.error || "";
    const text = entry.result || "";
    return {
      key: `${task.id}-${index}`,
      at: entry.at || fallbackAt,
      level: error ? "error" : WARN_PATTERN.test(text) ? "warn" : "info",
      step: entry.step || "step",
      text,
      error,
      temp_password: entry.temp_password || "",
      task,
    };
  });

  if (!events.length) {
    events.push({
      key: `${task.id}-status`,
      at: task.completed_at || fallbackAt,
      level: task.status === "failed" ? "error" : task.status === "needs_review" ? "warn" : "info",
      step: `task ${String(task.status || "pending").replace(/_/g, " ")}`,
      text: task.error || "No step log recorded for this task yet.",
      error: task.error || "",
      temp_password: "",
      task,
    });
  }

  return events;
}

export function matchesSearch(event, search) {
  const query = String(search || "").trim().toLowerCase();
  if (!query) return true;
  return [
    event.task?.item_name,
    event.task?.identifier,
    event.task?.project_name,
    event.step,
    event.text,
    event.error,
  ]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(query));
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

export function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}