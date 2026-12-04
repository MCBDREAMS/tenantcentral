import React from "react";
import { AlertTriangle, CalendarClock, FolderTree, Timer } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";

export const COMMON_FOLDERS = [
  "Inbox", "Sent Items", "Drafts", "Deleted Items", "Archive",
  "Junk Email", "Calendar", "Contacts", "Tasks", "Notes",
];

export const EMPTY_RUN_SETTINGS = {
  scheduleMode: "immediate",
  scheduledAt: "",
  timeFilterMode: "all",
  timeFilterStart: "",
  timeFilterEnd: "",
  folderFilterMode: "all",
  includeFolders: [],
  excludeFolders: [],
};

// Validation shared by the wizard (Next gate) and the run console.
export function validateRunSettings(s) {
  if (s.scheduleMode === "scheduled") {
    if (!s.scheduledAt) return { valid: false, message: "Pick the date and time the migration should start." };
    if (new Date(s.scheduledAt).getTime() <= Date.now()) {
      return { valid: false, message: "The scheduled time must be in the future." };
    }
  }
  if (s.timeFilterMode === "custom" && s.timeFilterStart && s.timeFilterEnd) {
    if (new Date(s.timeFilterStart).getTime() > new Date(s.timeFilterEnd).getTime()) {
      return { valid: false, message: "The date range must start on or before it ends." };
    }
  }
  if (s.folderFilterMode === "include" && s.includeFolders.length === 0) {
    return { valid: false, message: "Choose at least one folder to include." };
  }
  if (s.folderFilterMode === "exclude" && s.excludeFolders.length === COMMON_FOLDERS.length) {
    return { valid: false, message: "Excluding every folder would migrate nothing." };
  }
  return { valid: true, message: "" };
}

const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const toUtcIso = (local) => (local ? new Date(local).toISOString() : "");

const TIME_PRESETS = [
  { id: "all", label: "All dates" },
  { id: "last_90_days", label: "Last 90 days" },
  { id: "older_than_1_year", label: "Older than 1 year" },
  { id: "custom", label: "Custom range" },
];

// SCREEN 9 — Migration settings. Scheduler, time filter and folder filter are always on
// screen and all three are carried into the batch and the host job payload.
export default function MigrationSettingsStep({ settings, setSettings }) {
  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const validation = validateRunSettings(settings);

  const toggleFolder = (listKey, name) =>
    set({
      [listKey]: settings[listKey].includes(name)
        ? settings[listKey].filter((f) => f !== name)
        : [...settings[listKey], name],
    });

  return (
    <div className="space-y-4">
      {/* (1) Scheduler */}
      <div className="bg-card border rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-primary" />
          <h3 className="font-medium">Scheduler</h3>
        </div>
        <label className="flex items-start gap-3 p-3 border rounded-lg cursor-pointer">
          <input
            type="radio"
            name="schedule-mode"
            checked={settings.scheduleMode === "immediate"}
            onChange={() => set({ scheduleMode: "immediate", scheduledAt: "" })}
            className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
          />
          <div>
            <div className="text-sm font-medium">Run as soon as validated</div>
            <div className="text-xs text-muted-foreground">Start the copy as soon as the batch is created and validated.</div>
          </div>
        </label>
        <label className="flex items-start gap-3 p-3 border rounded-lg cursor-pointer">
          <input
            type="radio"
            name="schedule-mode"
            checked={settings.scheduleMode === "scheduled"}
            onChange={() => set({ scheduleMode: "scheduled" })}
            className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
          />
          <div className="flex-1">
            <div className="text-sm font-medium">Schedule for a date and time</div>
            <div className="text-xs text-muted-foreground">
              Entered in {timezone}, stored and handed to the host in UTC.
            </div>
          </div>
        </label>
        {settings.scheduleMode === "scheduled" && (
          <div className="pl-8 space-y-1">
            <Label className="text-xs">Start time ({timezone})</Label>
            <Input
              type="datetime-local"
              className="max-w-xs"
              value={toLocalInput(settings.scheduledAt)}
              onChange={(e) => set({ scheduledAt: toUtcIso(e.target.value) })}
            />
            {settings.scheduledAt && (
              <p className="text-xs text-muted-foreground">
                UTC: {new Date(settings.scheduledAt).toISOString().replace("T", " ").slice(0, 16)}
              </p>
            )}
          </div>
        )}
      </div>

      {/* (2) Time filter */}
      <div className="bg-card border rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Timer className="h-4 w-4 text-primary" />
          <h3 className="font-medium">Time filter</h3>
        </div>
        <p className="text-xs text-muted-foreground">Limit which mailbox items are copied by date.</p>
        <div className="grid sm:grid-cols-2 gap-2">
          {TIME_PRESETS.map((p) => (
            <label key={p.id} className="flex items-center gap-2 p-2.5 border rounded-lg cursor-pointer text-sm">
              <input
                type="radio"
                name="time-filter"
                checked={settings.timeFilterMode === p.id}
                onChange={() => set({ timeFilterMode: p.id })}
                className="h-4 w-4 accent-[hsl(var(--primary))]"
              />
              {p.label}
            </label>
          ))}
        </div>
        {settings.timeFilterMode === "custom" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">From (leave empty for open-ended)</Label>
              <Input type="date" value={settings.timeFilterStart} onChange={(e) => set({ timeFilterStart: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">To (leave empty for open-ended)</Label>
              <Input type="date" value={settings.timeFilterEnd} onChange={(e) => set({ timeFilterEnd: e.target.value })} />
            </div>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Applies to mailbox items (mail, calendar, contacts, tasks). Archives follow the same range when they are in scope.
        </p>
      </div>

      {/* (3) Folder filter */}
      <div className="bg-card border rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <FolderTree className="h-4 w-4 text-primary" />
          <h3 className="font-medium">Folder filter</h3>
        </div>
        <div className="grid sm:grid-cols-3 gap-2">
          {[
            { id: "all", label: "All folders" },
            { id: "include", label: "Only selected folders" },
            { id: "exclude", label: "All except selected" },
          ].map((m) => (
            <label key={m.id} className="flex items-center gap-2 p-2.5 border rounded-lg cursor-pointer text-sm">
              <input
                type="radio"
                name="folder-filter"
                checked={settings.folderFilterMode === m.id}
                onChange={() => set({ folderFilterMode: m.id })}
                className="h-4 w-4 accent-[hsl(var(--primary))]"
              />
              {m.label}
            </label>
          ))}
        </div>
        {settings.folderFilterMode !== "all" && (
          <div className="grid sm:grid-cols-2 gap-1.5">
            {COMMON_FOLDERS.map((name) => {
              const listKey = settings.folderFilterMode === "include" ? "includeFolders" : "excludeFolders";
              return (
                <label key={name} className="flex items-center gap-2 text-sm px-1 py-1 cursor-pointer">
                  <Checkbox
                    checked={settings[listKey].includes(name)}
                    onCheckedChange={() => toggleFolder(listKey, name)}
                  />
                  {name}
                </label>
              );
            })}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Common folders are always available. Custom folders are not discoverable per mailbox yet, so they are copied
          according to this rule at run time.
        </p>
      </div>

      {!validation.valid && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{validation.message}</span>
        </div>
      )}
    </div>
  );
}