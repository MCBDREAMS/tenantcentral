import React, { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

// Browsable, searchable list of REAL mailboxes from the connected source tenant.
// One component serves the include picker, the exclude picker and the read-only
// "what does All cover" preview.
export default function MailboxPicker({
  open, onOpenChange, title, mailboxes, selected = [], onConfirm, readOnly = false, single = false,
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(selected || []);

  useEffect(() => {
    if (open) {
      setQuery("");
      setPicked(selected || []);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return mailboxes || [];
    return (mailboxes || []).filter((m) =>
      `${m.displayName || ""} ${m.smtp || ""} ${m.upn || ""}`.toLowerCase().includes(q),
    );
  }, [mailboxes, query]);

  const toggle = (smtp) =>
    setPicked((p) => (single ? [smtp] : p.includes(smtp) ? p.filter((s) => s !== smtp) : [...p, smtp]));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search display name or primary SMTP…"
            className="pl-8"
          />
        </div>

        <div className="overflow-auto border rounded-lg divide-y min-h-[220px]">
          {filtered.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">No mailbox matches this search.</p>
          )}
          {filtered.map((m) => (
            <label key={m.smtp} className="flex items-center gap-3 px-3 py-2 hover:bg-muted/40 cursor-pointer">
              <Checkbox
                checked={picked.includes(m.smtp)}
                disabled={readOnly}
                onCheckedChange={() => !readOnly && toggle(m.smtp)}
              />
              <div className="min-w-0">
                <div className="text-sm truncate">{m.displayName}</div>
                <div className="text-xs text-muted-foreground truncate">
                  {m.smtp}
                  {m.enabled === false ? " · disabled account" : ""}
                </div>
              </div>
            </label>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {filtered.length} shown · {picked.length} selected
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
            {!readOnly && (
              <Button
                onClick={() => {
                  onConfirm(picked);
                  onOpenChange(false);
                }}
              >
                Use selection
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}