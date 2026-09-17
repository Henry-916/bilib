import { useCallback, useEffect, useRef, useState } from 'react';
import { send, type WorkspaceSearchResults } from '@/core/messaging';

export type WorkspaceSearchStatus = 'idle' | 'loading' | 'results' | 'empty' | 'error';

export interface WorkspaceSearchState {
  status: WorkspaceSearchStatus;
  query: string;
  results: WorkspaceSearchResults | null;
  error: string | null;
}

const IDLE: WorkspaceSearchState = { status: 'idle', query: '', results: null, error: null };

function totalHits(results: WorkspaceSearchResults): number {
  return results.projects.length + results.sources.length + results.conversations.length + results.knowledge.length;
}

/**
 * Workspace-wide search state. The worker owns matching, scope and Shared
 * Source de-duplication; this hook only keeps the newest reply. Every run,
 * clear or re-run bumps `generation`, so a late reply for an older query is
 * dropped, and navigation started from an older result set can check whether
 * it is still current.
 */
export function useWorkspaceSearch() {
  const [state, setState] = useState<WorkspaceSearchState>(IDLE);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const queryRef = useRef('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const run = useCallback(async (rawQuery: string) => {
    const query = rawQuery.trim();
    const generation = ++generationRef.current;
    queryRef.current = query;
    if (!query) {
      setState(IDLE);
      return;
    }
    const isCurrent = () => mountedRef.current && generation === generationRef.current;
    setState({ status: 'loading', query, results: null, error: null });
    try {
      const reply = await send({ type: 'SEARCH_WORKSPACE', query });
      if (!isCurrent()) return;
      if (!reply || reply.ok !== true) {
        setState({ status: 'error', query, results: null, error: reply && reply.ok === false ? reply.error : '搜索失败' });
        return;
      }
      const results: WorkspaceSearchResults = {
        projects: reply.projects ?? [],
        sources: reply.sources ?? [],
        conversations: reply.conversations ?? [],
        knowledge: reply.knowledge ?? [],
      };
      setState({ status: totalHits(results) > 0 ? 'results' : 'empty', query, results, error: null });
    } catch (err) {
      if (!isCurrent()) return;
      setState({ status: 'error', query, results: null, error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  const clear = useCallback(() => {
    generationRef.current += 1;
    queryRef.current = '';
    setState(IDLE);
  }, []);

  /** Re-runs the active query, e.g. after data changed underneath the results. */
  const rerun = useCallback(() => {
    if (queryRef.current) void run(queryRef.current);
  }, [run]);

  const currentGeneration = useCallback(() => generationRef.current, []);

  return { state, run, clear, rerun, currentGeneration };
}
