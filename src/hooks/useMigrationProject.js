import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

const KEY = "migration_project_id";

// Shared active-project selection for every Migration page.
export default function useMigrationProject() {
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(() => {
    try {
      return sessionStorage.getItem(KEY) || "";
    } catch {
      return "";
    }
  });
  const [loading, setLoading] = useState(true);

  const reload = async () => {
    const list = await base44.entities.MigrationProject.list();
    const sorted = [...list].sort((a, b) =>
      String(b.last_activity || b.created_date || "").localeCompare(String(a.last_activity || a.created_date || "")),
    );
    setProjects(sorted);
    setProjectId((current) => {
      const valid = sorted.find((p) => p.id === current);
      const next = valid?.id || sorted[0]?.id || "";
      try {
        if (next) sessionStorage.setItem(KEY, next);
      } catch {
        // private mode — selection simply is not persisted
      }
      return next;
    });
    setLoading(false);
  };

  useEffect(() => {
    reload();
  }, []);

  const select = (id) => {
    try {
      sessionStorage.setItem(KEY, id);
    } catch {
      // ignore
    }
    setProjectId(id);
  };

  const project = projects.find((p) => p.id === projectId) || null;

  return { projects, project, projectId, select, loading, reload };
}