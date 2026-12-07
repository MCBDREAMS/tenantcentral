import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

// Shared active-project selection for every Migration page.
//
// The selection is recorded on the project record itself (last_activity), so the
// current project is the same on every device and for every administrator instead
// of living in this browser's session storage.
export default function useMigrationProject() {
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(() => new URLSearchParams(window.location.search).get("project") || "");
  const [loading, setLoading] = useState(true);

  const reload = async () => {
    const list = await base44.entities.MigrationProject.list();
    const sorted = [...list].sort((a, b) =>
      String(b.last_activity || b.created_date || "").localeCompare(String(a.last_activity || a.created_date || "")),
    );
    setProjects(sorted);
    setProjectId((current) => {
      const valid = sorted.find((p) => p.id === current);
      return valid?.id || sorted[0]?.id || "";
    });
    setLoading(false);
  };

  useEffect(() => {
    reload();
  }, []);

  const select = (id) => {
    setProjectId(id);
    const params = new URLSearchParams(window.location.search);
    params.set("project", id);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
    // Stamp the project so every other device resolves it as the current one.
    base44.entities.MigrationProject.update(id, { last_activity: new Date().toISOString() }).catch(() => {
      // selection stays local if this user may not update the project
    });
  };

  const project = projects.find((p) => p.id === projectId) || null;

  return { projects, project, projectId, select, loading, reload };
}