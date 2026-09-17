import { useCallback, useEffect, useRef, useState } from 'react';
import {
  send,
  type ImportProjectSourceResult,
  type ProjectKnowledgeSummary,
  type SourceKnowledgeStatus,
} from '@/core/messaging';

export const KNOWLEDGE_STATUS_POLL_MS = 2000;

export interface ProjectKnowledgeStatusState {
  projectId: string;
  byId: Record<string, SourceKnowledgeStatus>;
  summary: ProjectKnowledgeSummary;
}

let retryCounter = 0;
function createRetryOperationId(): string {
  retryCounter += 1;
  return `knowledge-retry-${Date.now()}-${retryCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Readiness of every Source in the selected Project, read with one batched
 * worker request. The hook never derives readiness itself: it only stores
 * what `GET_PROJECT_SOURCE_KNOWLEDGE_STATUS` answered, re-reads it after a
 * retry, and keeps polling while the worker reports work in flight.
 */
export function useProjectKnowledgeStatus(
  projectId: string | null,
  options: { keepPolling?: boolean } = {},
) {
  const [state, setState] = useState<ProjectKnowledgeStatusState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingRetries, setPendingRetries] = useState<ReadonlySet<string>>(() => new Set());
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});

  const projectIdRef = useRef(projectId);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  if (projectIdRef.current !== projectId) {
    projectIdRef.current = projectId;
    generationRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const target = projectIdRef.current;
    if (!target) return;
    const generation = ++generationRef.current;
    const isCurrent = () =>
      mountedRef.current && generation === generationRef.current && projectIdRef.current === target;
    try {
      const reply = await send({ type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', projectId: target });
      if (!isCurrent()) return;
      if (!reply || typeof reply !== 'object' || reply.ok !== true || !Array.isArray(reply.sources)) {
        const message =
          reply && typeof reply === 'object' && reply.ok === false ? reply.error : '无法读取知识状态';
        setError(message);
        return;
      }
      const byId: Record<string, SourceKnowledgeStatus> = {};
      for (const status of reply.sources) byId[status.sourceId] = status;
      setState({ projectId: target, byId, summary: reply.summary });
      setError(null);
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    setState(null);
    setError(null);
    setPendingRetries(new Set());
    setRetryErrors({});
    if (projectId) void refresh();
  }, [projectId, refresh]);

  const hasIndexing = Boolean(state && state.summary.indexing > 0);
  const shouldPoll = Boolean(projectId) && (hasIndexing || pendingRetries.size > 0 || options.keepPolling);

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void refresh();
    }, KNOWLEDGE_STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [shouldPoll, refresh]);

  /**
   * Re-runs the single-Source import/index path for one Source. A user retry
   * always forces the index: an indexed document whose later refresh failed at
   * the same transcript version would otherwise be deduplicated as
   * `already-indexed`, reporting success while nothing was rebuilt.
   */
  const retry = useCallback(
    async (sourceId: string): Promise<ImportProjectSourceResult | null> => {
      const target = projectIdRef.current;
      if (!target || pendingRetries.has(sourceId)) return null;
      setPendingRetries((prev) => new Set(prev).add(sourceId));
      setRetryErrors((prev) => {
        const next = { ...prev };
        delete next[sourceId];
        return next;
      });
      let result: ImportProjectSourceResult;
      const request = send({
        type: 'IMPORT_PROJECT_SOURCE',
        operationId: createRetryOperationId(),
        projectId: target,
        sourceId,
        force: true,
      });
      // The worker registers the operation before its first await, so this
      // read already reports the Source as indexing.
      void refresh();
      try {
        result = await request;
      } catch (err) {
        result = {
          ok: false,
          reason: 'network-error',
          error: err instanceof Error ? err.message : String(err),
          operationId: '',
          projectId: target,
          sourceId,
        };
      }
      if (!mountedRef.current || projectIdRef.current !== target) return result;
      setPendingRetries((prev) => {
        const next = new Set(prev);
        next.delete(sourceId);
        return next;
      });
      if (!result.ok && result.reason !== 'cancelled') {
        setRetryErrors((prev) => ({ ...prev, [sourceId]: describeImportFailure(result) }));
      }
      await refresh();
      return result;
    },
    [pendingRetries, refresh],
  );

  const visibleState = state && state.projectId === projectId ? state : null;
  return { state: visibleState, error, refresh, retry, pendingRetries, retryErrors };
}

const FAILURE_TEXT: Record<string, string> = {
  cancelled: '已取消',
  'membership-revoked': '该来源已不在此项目中',
  'source-not-found': '来源不存在',
  'project-not-found': '项目不存在',
  unsupported: '不支持后台获取字幕',
  'identity-mismatch': '视频分P信息不一致',
  'no-subtitles': '该视频没有可用字幕',
  'login-required': '需要登录 Bilibili 才能获取字幕',
  'persistence-failure': '保存字幕失败',
  'index-failure': '建立知识失败',
  'network-error': '网络或内部错误',
};

export function describeImportFailure(result: { reason?: string; error?: string }): string {
  const base = (result.reason && FAILURE_TEXT[result.reason]) || '导入失败';
  return result.error && result.reason !== 'cancelled' ? `${base}：${result.error}` : base;
}
