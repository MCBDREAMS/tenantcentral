import React from "react";
import { Button } from "@/components/ui/button";
import { CheckSquare, X, Loader2 } from "lucide-react";

export default function SelectionToolbar({ selectedCount, total, filtering, busy, onSelectAll, onClear }) {
  return (
    <div className="flex flex-wrap items-center gap-2 mb-2">
      <Button variant="outline" size="sm" onClick={onSelectAll} disabled={!!busy || !total}>
        {busy === "select" ? <Loader2 className="animate-spin" /> : <CheckSquare />}
        {filtering ? "Select all matching" : `Select all (${total})`}
      </Button>
      {selectedCount > 0 && (
        <Button variant="ghost" size="sm" onClick={onClear} disabled={!!busy}>
          <X />
          Clear selection
        </Button>
      )}
      <span className="text-xs text-muted-foreground ml-auto">
        {selectedCount > 0
          ? filtering
            ? `${selectedCount} selected`
            : `${selectedCount} of ${total} selected`
          : "Nothing selected"}
      </span>
    </div>
  );
}