import React from 'react';
import { RefreshCw, Play, FlaskConical, ArrowRightLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export default function WorkloadControls({ busy, selected, runnable, done, search, setSearch, discover, start, dryRun, sync }) {
  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={discover} disabled={!!busy}>
          {busy === 'discover' ? <Loader2 className="animate-spin" /> : <RefreshCw />}Discover from source
        </Button>
        <Button variant="outline" size="sm" onClick={dryRun} disabled={!!busy || !selected}>
          {busy === 'dry_run' ? <Loader2 className="animate-spin" /> : <FlaskConical />}Dry run selected ({selected})
        </Button>
        <Button size="sm" onClick={start} disabled={!!busy || !runnable}>
          {busy === 'run' ? <Loader2 className="animate-spin" /> : <Play />}Start selected ({runnable})
        </Button>
        <Button variant="outline" size="sm" onClick={sync} disabled={!!busy || !done}>
          {busy === 'sync' ? <Loader2 className="animate-spin" /> : <ArrowRightLeft />}Incremental sync
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">Select items for a batch, or use Dry run and Start on an individual row.</p>
        <Input aria-label="Search migration items" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search items…" className="w-full sm:w-64" />
      </div>
    </div>
  );
}