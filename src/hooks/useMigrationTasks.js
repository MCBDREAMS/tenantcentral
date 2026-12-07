import { useEffect, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';

export default function useMigrationTasks(projectId, workload, search) {
  const client = useQueryClient();
  const [term, setTerm] = useState('');
  useEffect(() => { const timer = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(timer); }, [search]);
  const scope = { project_id: projectId, workload };
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const query = term ? { ...scope, $or: [{ item_name: { $regex: escaped, $options: 'i' } }, { identifier: { $regex: escaped, $options: 'i' } }] } : scope;
  const list = useInfiniteQuery({
    queryKey: ['migration-items', projectId, workload, term], enabled: !!projectId,
    initialPageParam: undefined,
    queryFn: ({ pageParam }) => base44.entities.MigrationTask.filter(query, { sort: '-created_date', limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (page) => page.has_more ? page.next_cursor : undefined,
  });
  const summary = useQuery({
    queryKey: ['migration-summary', projectId, workload], enabled: !!projectId,
    queryFn: () => base44.entities.MigrationTask.aggregate({ query: scope, groupBy: 'status', sum: ['items_migrated'] }),
  });
  const stats = (summary.data?.rows || []).reduce((value, row) => ({
    total: value.total + row.count,
    done: value.done + (row.status === 'completed' ? row.count : 0),
    failed: value.failed + (['failed', 'needs_review'].includes(row.status) ? row.count : 0),
    migratedItems: value.migratedItems + (row.sum_items_migrated || 0),
  }), { total: 0, done: 0, failed: 0, migratedItems: 0 });
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ['migration-items', projectId, workload] }),
    client.invalidateQueries({ queryKey: ['migration-summary', projectId, workload] }),
  ]);
  // Loads every task matching the current scope/search, not just the visible page,
  // so "Select all" covers items the user has not scrolled to yet.
  const fetchAll = async () => {
    const items = [];
    let cursor;
    do {
      const page = await base44.entities.MigrationTask.filter(query, { sort: '-created_date', limit: 200, ...(cursor ? { cursor } : {}) });
      items.push(...(page.items || []));
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
    return items;
  };
  return { tasks: list.data?.pages.flatMap((page) => page.items || []) || [], stats, refresh, fetchAll,
    loading: list.isPending || (term !== search.trim()), error: list.error || summary.error,
    hasMore: list.hasNextPage, loadMore: list.fetchNextPage, loadingMore: list.isFetchingNextPage };
}