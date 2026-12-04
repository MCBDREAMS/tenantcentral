/** ISO 8601 + human-readable local pair for status / log payloads. */
export interface TimedStamp {
  at: string;
  atLocal: string;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Human-readable local stamp (uses process TZ / host locale). */
export function formatLocal(isoOrDate: string | Date | null | undefined): string | null {
  if (!isoOrDate) return null;
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return typeof isoOrDate === "string" ? isoOrDate : null;
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(d);
}

export function timed(iso?: string | null): TimedStamp {
  const at = iso && String(iso).trim() ? String(iso) : nowIso();
  return { at, atLocal: formatLocal(at) || at };
}

export function stampNow(): TimedStamp {
  return timed(nowIso());
}
