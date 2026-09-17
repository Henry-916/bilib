import { useCallback, useEffect, useRef, useState } from 'react';
import { send, type ProjectKnowledgeItem } from '@/core/messaging';

export type ExplorerStatus = 'idle' | 'loading' | 'results' | 'empty' | 'error';

export interface KnowledgeSearchState {
  status: ExplorerStatus;
  query: string;
  hits: ProjectKnowledgeItem[];
  error: string | null;
}

export interface SourceKnowledgeBrowseState {
  status: ExplorerStatus;
  sourceId: string | null;
  sourceTitle: string;
  chunks: ProjectKnowledgeItem[];
  error: string | null;
}

const IDLE_SEARCH: KnowledgeSearchState = { status: 'idle', query: '', hits: [], error: null };
const IDLE_BROWSE: SourceKnowledgeBrowseState = {
  status: 'idle',
  sourceId: null,
  sourceTitle: '',
  chunks: [],
  error: null,
};

/**
 * Explorer state for one Project. Every request is tagged with the Project it
 * was made for and a per-kind generation: a response is applied only when it
 * is still the newest request of its kind for the current Project, so a slow
 * earlier search, or anything started before a Project switch, is dropped.
 * The worker enforces the scope; this hook never filters results itself.
 */
export function useProjectKnowledgeExplorer(projectId: string | null) {
  const [search, setSearch] = useState<KnowledgeSearchState>(IDLE_SEARCH);
  const [browse, setBrowse] = useState<SourceKnowledgeBrowseState>(IDLE_BROWSE);

  const projectIdRef = useRef(projectId);
  const searchGenRef = useRef(0);
  const browseGenRef = useRef(0);
  const mountedRef = useRef(true);

  if (projectIdRef.current !== projectId) {
    projectIdRef.current = projectId;
    searchGenRef.current += 1;
    browseGenRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchGenRef.current += 1;
      browseGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setSearch(IDLE_SEARCH);
    setBrowse(IDLE_BROWSE);
  }, [projectId]);

  const runSearch = useCallback(async (rawQuery: string) => {
    const target = projectIdRef.current;
    const query = rawQuery.trim();
    const generation = ++searchGenRef.current;
    if (!target) return;
    if (!query) {
      setSearch(IDLE_SEARCH);
      return;
    }
    const isCurrent = () =>
      mountedRef.current && generation === searchGenRef.current && projectIdRef.current === target;
    setSearch({ status: 'loading', query, hits: [], error: null });
    try {
      const reply = await send({ type: 'SEARCH_PROJECT_KNOWLEDGE', projectId: target, query });
      if (!isCurrent()) return;
      if (!reply || reply.ok !== true || reply.projectId !== target || !Array.isArray(reply.hits)) {
        const error = reply && reply.ok === false ? reply.error : '搜索失败';
        setSearch({ status: 'error', query, hits: [], error });
        return;
      }
      setSearch({
        status: reply.hits.length > 0 ? 'results' : 'empty',
        query,
        hits: reply.hits,
        error: null,
      });
    } catch (err) {
      if (!isCurrent()) return;
      setSearch({ status: 'error', query, hits: [], error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  const clearSearch = useCallback(() => {
    searchGenRef.current += 1;
    setSearch(IDLE_SEARCH);
  }, []);

  const openSource = useCallback(async (sourceId: string, sourceTitle: string) => {
    const target = projectIdRef.current;
    const generation = ++browseGenRef.current;
    if (!target) return;
    const isCurrent = () =>
      mountedRef.current && generation === browseGenRef.current && projectIdRef.current === target;
    setBrowse({ status: 'loading', sourceId, sourceTitle, chunks: [], error: null });
    try {
      const reply = await send({ type: 'GET_SOURCE_KNOWLEDGE_CHUNKS', projectId: target, sourceId });
      if (!isCurrent()) return;
      if (!reply || reply.ok !== true || reply.projectId !== target || reply.sourceId !== sourceId) {
        const error = reply && reply.ok === false ? reply.error : '读取知识失败';
        setBrowse({ status: 'error', sourceId, sourceTitle, chunks: [], error });
        return;
      }
      setBrowse({
        status: reply.chunks.length > 0 ? 'results' : 'empty',
        sourceId,
        sourceTitle,
        chunks: reply.chunks,
        error: null,
      });
    } catch (err) {
      if (!isCurrent()) return;
      setBrowse({
        status: 'error',
        sourceId,
        sourceTitle,
        chunks: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const closeSource = useCallback(() => {
    browseGenRef.current += 1;
    setBrowse(IDLE_BROWSE);
  }, []);

  return { search, browse, runSearch, clearSearch, openSource, closeSource };
}
