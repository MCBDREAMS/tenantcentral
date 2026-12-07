import React from 'react';
import { Play, FlaskConical } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function MigrationTaskActions({ task, busy, onStart, onDryRun }) {
  const running = task.status === 'in_progress';
  const finished = task.status === 'completed';
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" variant="outline" onClick={() => onDryRun(task)} disabled={!!busy || running} aria-label={`Dry run ${task.item_name}`}>
        <FlaskConical className="h-3.5 w-3.5" /> Dry run
      </Button>
      <Button size="sm" onClick={() => onStart(task)} disabled={!!busy || running || finished} aria-label={`Start ${task.item_name}`}>
        <Play className="h-3.5 w-3.5" /> {running ? 'Running' : finished ? 'Completed' : task.status === 'failed' ? 'Retry' : 'Start'}
      </Button>
    </div>
  );
}