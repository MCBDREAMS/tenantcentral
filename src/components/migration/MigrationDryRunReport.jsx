import React from 'react';
import { FlaskConical } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

export default function MigrationDryRunReport({ report }) {
  if (!report) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-4 mb-5" aria-live="polite">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><FlaskConical className="h-4 w-4 text-primary" />Dry run results</h2>
      <p className="text-xs text-muted-foreground mt-2 mb-3">{report.notice || 'Read-only preflight. No tenant changes were made.'}</p>
      {report.remaining > 0 && <p className="text-sm text-destructive mb-3">{report.remaining} item(s) were not checked.</p>}
      <div className="space-y-3">
        {report.results.map((result) => (
          <details key={result.source_id} open className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium">
              {result.item_name} <Badge variant={result.status === 'blocked' ? 'destructive' : 'outline'} className="ml-2">{result.status === 'blocked' ? 'Blocked' : result.status === 'review' ? 'Review warnings' : 'Preflight passed'}</Badge>
            </summary>
            <p className="text-xs text-muted-foreground my-2">{result.plan}</p>
            <ul className="space-y-2">
              {result.checks.map((check, index) => (
                <li key={index} className="text-xs break-words">
                  <span className={check.ok ? 'font-medium text-foreground' : check.severity === 'blocker' ? 'font-medium text-destructive' : 'font-medium text-primary'}>{check.ok ? 'PASS' : check.severity === 'blocker' ? 'BLOCKED' : 'REVIEW'} · {check.check}</span>
                  <span className="block mt-0.5 text-muted-foreground">{check.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}