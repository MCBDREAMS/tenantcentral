import { useEffect, useRef, useState } from 'react';
import { base44 } from '@/api/base44Client';

export default function useMigrationExecution({ project, workload = null, forceBatch = false, onChanged }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [report, setReport] = useState(null);
  const lock = useRef(false);
  const context = useRef(project?.id);
  context.current = project?.id;
  useEffect(() => { setReport(null); setError(''); setMessage(''); }, [project?.id, workload]);

  const execute = async (action, tasks) => {
    if (!project?.id || !tasks.length || lock.current) return;
    const scope = workload || tasks[0].workload;
    if (tasks.some((task) => task.workload !== scope)) return;
    const projectId = project.id;
    const current = () => context.current === projectId;
    lock.current = true;
    setBusy(action); setError(''); setMessage(''); setReport(null);
    let queue = tasks.map((task) => ({ source_id: task.source_id, name: task.item_name, identifier: task.identifier }));
    const results = [];
    const processed = [];
    const maxRounds = action === 'dry_run' ? Math.ceil(queue.length / 10) : 8;
    try {
      for (let round = 0; queue.length && round < maxRounds; round++) {
        if (!current()) break;
        const res = await base44.functions.invoke('migrationEngine', { action, project_id: projectId, workload: scope, items: queue, force_batch: forceBatch });
        if (res.data?.error) throw new Error(res.data.error);
        queue = res.data?.remaining || [];
        if (action === 'dry_run') {
          results.push(...(res.data?.results || []));
          if (current()) setReport({ ...res.data, results: [...results], remaining: queue.length });
        } else {
          processed.push(...(res.data?.processed || []));
          await onChanged?.();
        }
      }
      if (!current()) return;
      if (action === 'dry_run') {
        setMessage(`Dry run checked ${results.length} item(s). No tenant changes were made.${queue.length ? ` ${queue.length} remain unchecked.` : ''}`);
      } else {
        const failed = processed.filter((task) => task.status === 'failed').length;
        const review = processed.filter((task) => task.status === 'needs_review').length;
        const completed = processed.filter((task) => task.status === 'completed').length;
        setMessage(`Run finished: ${completed} completed, ${failed} failed, ${review} need review.${queue.length ? ` ${queue.length} remain; press Start again to continue.` : ' See each task for its result.'}`);
        window.base44NativeBridge?.haptics?.notification(failed ? 'error' : 'success');
      }
    } catch (e) {
      if (current()) {
        setError(e.response?.data?.error || e.message || 'Migration action failed.');
        if (action === 'dry_run' && results.length) setReport({ results, remaining: queue.length, notice: 'Partial dry run. Only the items below were checked; no tenant changes were made.' });
        window.base44NativeBridge?.haptics?.notification('error');
      }
    } finally {
      lock.current = false;
      setBusy('');
    }
  };
  const clear = () => { setError(''); setMessage(''); setReport(null); };
  return { busy, error, message, report, execute, clear };
}