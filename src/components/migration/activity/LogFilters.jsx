import React from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { WORKLOAD_LABELS, TASK_STATUS } from "@/components/migration/taskStatus";

const ALL = "all";

export default function LogFilters({
  projects = [],
  projectId,
  onProject,
  workload,
  onWorkload,
  status,
  onStatus,
  level,
  onLevel,
  search,
  onSearch,
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 mb-4">
      <Select value={projectId} onValueChange={onProject}>
        <SelectTrigger className="w-[220px] h-9 text-sm">
          <SelectValue placeholder="All projects" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All projects</SelectItem>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={workload} onValueChange={onWorkload}>
        <SelectTrigger className="w-[180px] h-9 text-sm">
          <SelectValue placeholder="All workloads" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All workloads</SelectItem>
          {Object.entries(WORKLOAD_LABELS).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={status} onValueChange={onStatus}>
        <SelectTrigger className="w-[160px] h-9 text-sm">
          <SelectValue placeholder="All statuses" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All statuses</SelectItem>
          {Object.entries(TASK_STATUS).map(([value, meta]) => (
            <SelectItem key={value} value={value}>
              {meta.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={level} onValueChange={onLevel}>
        <SelectTrigger className="w-[150px] h-9 text-sm">
          <SelectValue placeholder="All levels" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All levels</SelectItem>
          <SelectItem value="error">Errors</SelectItem>
          <SelectItem value="warn">Warnings</SelectItem>
          <SelectItem value="info">Info</SelectItem>
        </SelectContent>
      </Select>

      <div className="relative flex-1 min-w-[200px]">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
        <Input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Search item, step or message..."
          className="h-9 pl-8 text-sm"
        />
      </div>
    </div>
  );
}