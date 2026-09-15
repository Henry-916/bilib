import { useCallback, useEffect, useRef, useState } from 'react';
import {
  send,
  type ImportProjectSourceFailureReason,
  type ImportProjectSourceResult,
  type ImportProjectSourceSuccessStatus,
  type Source,
} from '@/core/messaging';
import type { VideoInfo } from '@/core/transcript';

export interface BatchImportResultItem {
  sourceId: string;
  title: string;
  ok: boolean;
  status?: ImportProjectSourceSuccessStatus;
  reason?: ImportProjectSourceFailureReason;
  error?: string;
}

export interface BatchImportState {
  status: 'idle' | 'running' | 'completed' | 'cancelled';
  projectId: string | null;
  projectName: string | null;
  total: number;
  currentIndex: number;
  currentSourceTitle: string;
  successCount: number;
  failureCount: number;
  results: BatchImportResultItem[];
}

export interface ImportTarget {
  projectId: string;
  projectName: string;
  sources: Source[];
}

export interface UseProjectSourceImportOptions {
  isOpen: boolean;
  videoKey: string | null;
}

export interface UseProjectSourceImportResult {
  importTarget: ImportTarget | null;
  batchState: BatchImportState;
  prepareImportTarget: (
    projectId: string,
    projectName: string,
    succeededVideos: VideoInfo[],
  ) => Promise<void>;
  startImport: () => Promise<void>;
  cancelImport: () => void;
  clearImport: () => void;
}

let opCounter = 0;
function createOperationId(): string {
  opCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `import-op-${Date.now()}-${opCounter}-${rand}`;
}

function createInitialBatchState(
  projectId: string | null = null,
  projectName: string | null = null,
  total = 0,
): BatchImportState {
  return {
    status: 'idle',
    projectId,
    projectName,
    total,
    currentIndex: 0,
    currentSourceTitle: '',
    successCount: 0,
    failureCount: 0,
    results: [],
  };
}

export function useProjectSourceImport({
  isOpen,
  videoKey,
}: UseProjectSourceImportOptions): UseProjectSourceImportResult {
  const [importTarget, setImportTarget] = useState<ImportTarget | null>(null);
  const [batchState, setBatchState] = useState<BatchImportState>(() => createInitialBatchState());

  const isOpenRef = useRef(isOpen);
  const videoKeyRef = useRef<string | null>(videoKey);
  const batchGenRef = useRef(0);
  const activeOpIdRef = useRef<string | null>(null);
  const runOwnerRef = useRef<number | null>(null);
  const runTokenRef = useRef(0);

  isOpenRef.current = isOpen;
  videoKeyRef.current = videoKey;

  // Synchronous session invalidation during render:
  // When drawer closes or video identity changes, immediately cancel any active operation,
  // increment batch generation so in-flight calls are ignored, release run owner, and reset state.
  const sessionKey = `${isOpen ? 'open' : 'closed'}:${videoKey ?? ''}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    batchGenRef.current += 1;
    runOwnerRef.current = null;
    if (activeOpIdRef.current) {
      const opId = activeOpIdRef.current;
      activeOpIdRef.current = null;
      void send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT', operationId: opId }).catch(() => {});
    }
    setImportTarget(null);
    setBatchState(createInitialBatchState());
  }

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      batchGenRef.current += 1;
      runOwnerRef.current = null;
      if (activeOpIdRef.current) {
        const opId = activeOpIdRef.current;
        activeOpIdRef.current = null;
        void send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT', operationId: opId }).catch(() => {});
      }
    };
  }, []);

  const prepareImportTarget = useCallback(
    async (projectId: string, projectName: string, succeededVideos: VideoInfo[]) => {
      if (!isOpenRef.current || !videoKeyRef.current) return;
      const targetVideoKey = videoKeyRef.current;
      const currentGen = batchGenRef.current;

      try {
        const projectSources = await send({
          type: 'GET_PROJECT_SOURCES',
          projectId,
        });

        if (
          !isOpenRef.current ||
          videoKeyRef.current !== targetVideoKey ||
          batchGenRef.current !== currentGen
        ) {
          return;
        }

        if (!Array.isArray(projectSources)) {
          setImportTarget(null);
          return;
        }

        // Filter and match durable project sources for succeeded videos that are Bilibili
        const matched: Source[] = [];
        for (const v of succeededVideos) {
          const found = projectSources.find(
            (s) => s.video?.tid === 'bilibili' && s.video.vid === v.vid,
          );
          if (found && !matched.some((m) => m.id === found.id)) {
            matched.push(found);
          }
        }

        if (matched.length > 0) {
          setImportTarget({
            projectId,
            projectName,
            sources: matched,
          });
          setBatchState(createInitialBatchState(projectId, projectName, matched.length));
        } else {
          setImportTarget(null);
          setBatchState(createInitialBatchState());
        }
      } catch {
        if (
          !isOpenRef.current ||
          videoKeyRef.current !== targetVideoKey ||
          batchGenRef.current !== currentGen
        ) {
          return;
        }
        setImportTarget(null);
        setBatchState(createInitialBatchState());
      }
    },
    [],
  );

  const startImport = useCallback(async () => {
    if (!importTarget || importTarget.sources.length === 0) return;
    if (runOwnerRef.current !== null) {
      return;
    }
    const runToken = ++runTokenRef.current;
    runOwnerRef.current = runToken;

    const currentGen = ++batchGenRef.current;
    const targetVideoKey = videoKeyRef.current;
    const targetProjectId = importTarget.projectId;
    const targetProjectName = importTarget.projectName;
    const sourcesToImport = [...importTarget.sources];

    // If an operation was active from prior generation, cancel it
    if (activeOpIdRef.current) {
      const opId = activeOpIdRef.current;
      activeOpIdRef.current = null;
      void send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT', operationId: opId }).catch(() => {});
    }

    setBatchState({
      status: 'running',
      projectId: targetProjectId,
      projectName: targetProjectName,
      total: sourcesToImport.length,
      currentIndex: 0,
      currentSourceTitle: '',
      successCount: 0,
      failureCount: 0,
      results: [],
    });

    const isStale = () => {
      return (
        !isOpenRef.current ||
        videoKeyRef.current !== targetVideoKey ||
        batchGenRef.current !== currentGen
      );
    };

    try {
      for (let i = 0; i < sourcesToImport.length; i++) {
        if (isStale()) {
          return;
        }

        const source = sourcesToImport[i]!;
        const opId = createOperationId();
        activeOpIdRef.current = opId;

        setBatchState((prev) => {
          if (prev.status !== 'running' || isStale()) return prev;
          return {
            ...prev,
            currentIndex: i + 1,
            currentSourceTitle: source.title,
          };
        });

        let result: ImportProjectSourceResult;
        try {
          result = await send({
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: opId,
            projectId: targetProjectId,
            sourceId: source.id,
          });
        } catch (err) {
          result = {
            ok: false,
            reason: 'network-error',
            error: err instanceof Error ? err.message : String(err),
            operationId: opId,
            projectId: targetProjectId,
            sourceId: source.id,
          };
        } finally {
          if (activeOpIdRef.current === opId) {
            activeOpIdRef.current = null;
          }
        }

        if (isStale()) {
          return;
        }

        const isSuccess = result.ok === true;
        setBatchState((prev) => {
          if (prev.status !== 'running' || isStale()) return prev;
          return {
            ...prev,
            successCount: prev.successCount + (isSuccess ? 1 : 0),
            failureCount: prev.failureCount + (isSuccess ? 0 : 1),
            results: [
              ...prev.results,
              {
                sourceId: source.id,
                title: source.title,
                ok: isSuccess,
                status: result.ok ? result.status : undefined,
                reason: !result.ok ? result.reason : undefined,
                error: !result.ok ? result.error : undefined,
              },
            ],
          };
        });
      }

      if (!isStale()) {
        setBatchState((prev) => {
          if (prev.status !== 'running') return prev;
          return {
            ...prev,
            status: 'completed',
          };
        });
      }
    } finally {
      if (runOwnerRef.current === runToken) {
        runOwnerRef.current = null;
      }
    }
  }, [importTarget]);

  const cancelImport = useCallback(() => {
    batchGenRef.current += 1;
    runOwnerRef.current = null;
    const opToCancel = activeOpIdRef.current;
    activeOpIdRef.current = null;

    if (opToCancel) {
      void send({
        type: 'CANCEL_PROJECT_SOURCE_IMPORT',
        operationId: opToCancel,
      }).catch(() => {});
    }

    setBatchState((prev) => ({
      ...prev,
      status: 'cancelled',
    }));
  }, []);

  const clearImport = useCallback(() => {
    batchGenRef.current += 1;
    runOwnerRef.current = null;
    if (activeOpIdRef.current) {
      const opId = activeOpIdRef.current;
      activeOpIdRef.current = null;
      void send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT', operationId: opId }).catch(() => {});
    }
    setImportTarget(null);
    setBatchState(createInitialBatchState());
  }, []);

  return {
    importTarget,
    batchState,
    prepareImportTarget,
    startImport,
    cancelImport,
    clearImport,
  };
}
