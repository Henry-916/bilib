import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { send, type Conversation, type Project } from '@/core/messaging';
import {
  AlertCircleIcon,
  CheckIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from './icons';

export interface ConversationProjectScopeDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeConversation: Conversation | null;
  saveHistory: boolean | null;
  setProjectIds?: (id: string, projectIds: string[]) => Promise<Conversation | null>;
  onSetProjectIds?: (id: string, projectIds: string[]) => Promise<Conversation | null>;
  /** Optional project fetcher override for deterministic component testing */
  fetchProjectsOverride?: () => Promise<Project[]>;
}

export function ConversationProjectScopeDrawer({
  isOpen,
  onClose,
  activeConversation,
  saveHistory,
  setProjectIds,
  onSetProjectIds,
  fetchProjectsOverride,
}: ConversationProjectScopeDrawerProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [isProjectsReady, setIsProjectsReady] = useState(false);
  const [boundConversationId, setBoundConversationId] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [actionLoadingProjectId, setActionLoadingProjectId] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const isHistoryDisabled = saveHistory === false;
  const isTemporary = isHistoryDisabled || !activeConversation;

  const activeConvId = activeConversation?.id ?? null;

  const fetchGenerationRef = useRef(0);
  const prevConvIdRef = useRef<string | null>(activeConvId);
  const mutationTokenRef = useRef(0);
  const activeConversationIdRef = useRef<string | null>(activeConvId);
  activeConversationIdRef.current = activeConvId;
  const boundConversationIdRef = useRef<string | null | undefined>(boundConversationId);
  boundConversationIdRef.current = boundConversationId;

  // Track conversation switch synchronously during render
  const [prevRenderConvId, setPrevRenderConvId] = useState<string | null>(activeConvId);
  if (prevRenderConvId !== activeConvId) {
    setPrevRenderConvId(activeConvId);
    fetchGenerationRef.current += 1;
    mutationTokenRef.current += 1;
    setBoundConversationId(undefined);
    setIsProjectsReady(false);
    setProjects([]);
    setError(null);
    setSuccessMessage(null);
    setActionLoadingProjectId(null);
    setIsUpdating(false);
  }

  // The action basis is synchronously bound to the current active conversation
  const isBoundToCurrentConv =
    boundConversationId !== undefined && boundConversationId === activeConvId;
  const isActionableReady = isProjectsReady && isBoundToCurrentConv && !loadingProjects;
  const actionableProjects = isActionableReady ? projects : [];

  const isActionableReadyRef = useRef(isActionableReady);
  isActionableReadyRef.current = isActionableReady;

  const fetchProjects = useCallback(async () => {
    const gen = ++fetchGenerationRef.current;
    const targetConvId = activeConversationIdRef.current;
    setLoadingProjects(true);
    // Fetch start invalidates old list as an actionable scope basis
    setProjects([]);
    setIsProjectsReady(false);
    setBoundConversationId(undefined);
    setError(null);
    try {
      const res = fetchProjectsOverride
        ? await fetchProjectsOverride()
        : await send({ type: 'GET_PROJECTS' });
      if (
        fetchGenerationRef.current !== gen ||
        activeConversationIdRef.current !== targetConvId
      ) {
        return;
      }
      setProjects(Array.isArray(res) ? res : []);
      setBoundConversationId(targetConvId);
      setIsProjectsReady(true);
    } catch (err) {
      if (
        fetchGenerationRef.current !== gen ||
        activeConversationIdRef.current !== targetConvId
      ) {
        return;
      }
      setProjects([]);
      setIsProjectsReady(false);
      setBoundConversationId(undefined);
      setError(err instanceof Error ? err.message : '获取项目列表失败');
    } finally {
      if (
        fetchGenerationRef.current === gen &&
        activeConversationIdRef.current === targetConvId
      ) {
        setLoadingProjects(false);
      }
    }
  }, [fetchProjectsOverride]);

  // Handle open / close lifecycle
  useEffect(() => {
    if (isOpen) {
      void fetchProjects();
    } else {
      // Close invalidates old list and any pending operations
      fetchGenerationRef.current += 1;
      mutationTokenRef.current += 1;
      setProjects([]);
      setIsProjectsReady(false);
      setBoundConversationId(undefined);
      setLoadingProjects(false);
      setError(null);
      setSearchQuery('');
      setSuccessMessage(null);
      setActionLoadingProjectId(null);
      setIsUpdating(false);
    }
  }, [isOpen, fetchProjects]);

  // Handle conversation switch while open
  useEffect(() => {
    if (prevConvIdRef.current !== activeConvId) {
      prevConvIdRef.current = activeConvId;
      // Invalidate any in-flight fetch and mutation tokens from previous conversation
      fetchGenerationRef.current += 1;
      mutationTokenRef.current += 1;
      // Invalidate old list as an actionable scope basis
      setProjects([]);
      setIsProjectsReady(false);
      setBoundConversationId(undefined);
      setError(null);
      setSuccessMessage(null);
      setActionLoadingProjectId(null);
      setIsUpdating(false);
      if (isOpen) {
        void fetchProjects();
      }
    }
  }, [activeConvId, isOpen, fetchProjects]);

  // Derive effective selection exclusively from activeConversation.projectIds intersected with actionable projects
  const projectMap = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of actionableProjects) {
      map.set(p.id, p);
    }
    return map;
  }, [actionableProjects]);

  const effectiveProjectIds = useMemo(() => {
    if (!activeConversation?.projectIds || !isActionableReady) return [];
    return activeConversation.projectIds.filter((id) => projectMap.has(id));
  }, [activeConversation?.projectIds, projectMap, isActionableReady]);

  const effectiveProjectIdsSet = useMemo(() => {
    return new Set(effectiveProjectIds);
  }, [effectiveProjectIds]);

  const effectiveProjects = useMemo(() => {
    return effectiveProjectIds
      .map((id) => projectMap.get(id))
      .filter((p): p is Project => p != null);
  }, [effectiveProjectIds, projectMap]);

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return actionableProjects;
    const query = searchQuery.trim().toLowerCase();
    return actionableProjects.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        (p.description && p.description.toLowerCase().includes(query)),
    );
  }, [actionableProjects, searchQuery]);

  // Only enable mutation after current generation fetch succeeds and conversation is durable & active
  const canMutate =
    isActionableReady &&
    !isUpdating &&
    !isTemporary &&
    Boolean(activeConversation);

  // Mutation dispatcher with mutation token and conversation ID guard
  const updateScope = useCallback(
    async (targetProjectId: string, nextIds: string[], actionDesc: string) => {
      const targetConvId = activeConversation?.id;
      if (
        !targetConvId ||
        activeConversationIdRef.current !== targetConvId ||
        boundConversationIdRef.current !== targetConvId ||
        !isActionableReadyRef.current ||
        !canMutate ||
        isUpdating ||
        actionLoadingProjectId != null
      ) {
        // Block parallel clicks, stale button invocations, or unready/pending mutations
        return;
      }
      if (isTemporary || !activeConversation) {
        return;
      }
      const updater = setProjectIds ?? onSetProjectIds;
      if (!updater) {
        setError('未提供修改知识范围的方法');
        return;
      }

      const token = ++mutationTokenRef.current;

      setIsUpdating(true);
      setActionLoadingProjectId(targetProjectId);
      setError(null);
      setSuccessMessage(null);

      try {
        const result = await updater(targetConvId, nextIds);

        // Stale completion check: ignore if conversation switched or another mutation started
        if (
          mutationTokenRef.current !== token ||
          activeConversationIdRef.current !== targetConvId
        ) {
          return;
        }

        if (!result) {
          setError('更新知识范围失败，请重试');
        } else {
          setSuccessMessage(`已更新知识范围（${actionDesc}）`);
        }
      } catch (err) {
        if (
          mutationTokenRef.current !== token ||
          activeConversationIdRef.current !== targetConvId
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : '更新知识范围失败');
      } finally {
        // Guard: stale completion must NOT clear active conversation's busy lock
        if (
          mutationTokenRef.current === token &&
          activeConversationIdRef.current === targetConvId
        ) {
          setIsUpdating(false);
          setActionLoadingProjectId(null);
        }
      }
    },
    [canMutate, isUpdating, actionLoadingProjectId, isTemporary, activeConversation, setProjectIds, onSetProjectIds],
  );

  const handleAddProject = useCallback(
    (project: Project) => {
      const targetConvId = activeConversation?.id;
      if (
        !targetConvId ||
        activeConversationIdRef.current !== targetConvId ||
        boundConversationIdRef.current !== targetConvId ||
        !isActionableReadyRef.current ||
        !canMutate ||
        effectiveProjectIdsSet.has(project.id)
      ) {
        return;
      }
      const nextIds = [...effectiveProjectIds, project.id];
      void updateScope(project.id, nextIds, `添加「${project.name}」`);
    },
    [canMutate, effectiveProjectIds, effectiveProjectIdsSet, updateScope, activeConversation?.id],
  );

  const handleRemoveProject = useCallback(
    (project: Project) => {
      const targetConvId = activeConversation?.id;
      if (
        !targetConvId ||
        activeConversationIdRef.current !== targetConvId ||
        boundConversationIdRef.current !== targetConvId ||
        !isActionableReadyRef.current ||
        !canMutate ||
        !effectiveProjectIdsSet.has(project.id)
      ) {
        return;
      }
      const nextIds = effectiveProjectIds.filter((id) => id !== project.id);
      void updateScope(project.id, nextIds, `移除「${project.name}」`);
    },
    [canMutate, effectiveProjectIds, effectiveProjectIdsSet, updateScope, activeConversation?.id],
  );

  if (!isOpen) return null;

  return (
    <div
      data-testid="conversation-project-scope-drawer"
      className="absolute inset-0 z-20 flex flex-col bg-white/95 backdrop-blur-sm dark:bg-neutral-900/95"
    >
      {/* Top Header */}
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-3 py-2.5 dark:border-neutral-800">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800 dark:text-neutral-100">
          <FolderIcon className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
          <span>知识范围</span>
          <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-normal text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
            {`${effectiveProjectIds.length} / ${actionableProjects.length}`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={fetchProjects}
            disabled={loadingProjects || isUpdating}
            className="rounded p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            title="刷新项目列表"
            aria-label="刷新项目列表"
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${loadingProjects ? 'animate-spin text-blue-500' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            title="关闭"
            aria-label="关闭"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Target Conversation & Effective Projects Strip */}
      {activeConversation ? (
        <div className="border-b border-neutral-100 bg-neutral-50/70 px-3 py-2 text-[11px] text-neutral-600 dark:border-neutral-800/60 dark:bg-neutral-800/40 dark:text-neutral-400">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-neutral-400">当前会话：</span>
              <span
                className="truncate font-medium text-neutral-700 dark:text-neutral-300"
                title={activeConversation.title}
              >
                {activeConversation.title || '默认会话'}
              </span>
            </div>
            <span className="shrink-0 text-[10px] font-medium text-blue-600 dark:text-blue-400">
              {`已关联 ${effectiveProjectIds.length} 个项目`}
            </span>
          </div>
          {/* Chips summarizing current effective projects */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <span className="shrink-0 text-[10px] text-neutral-400">生效范围：</span>
            {loadingProjects ? (
              <span className="text-[10px] text-neutral-400 italic">
                正在加载项目列表…
              </span>
            ) : effectiveProjects.length === 0 ? (
              <span className="text-[10px] text-neutral-400 italic">
                未关联项目
              </span>
            ) : (
              effectiveProjects.map((p) => (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 py-0.5 pl-2 pr-1 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <span className="max-w-[120px] truncate">{p.name}</span>
                  <button
                    type="button"
                    disabled={!canMutate}
                    onClick={() => handleRemoveProject(p)}
                    className="rounded-full p-0.5 text-blue-500 hover:bg-blue-200/60 hover:text-blue-800 disabled:cursor-not-allowed disabled:opacity-40 dark:text-blue-400 dark:hover:bg-blue-800/60 dark:hover:text-blue-200"
                    title={`移除「${p.name}」`}
                    aria-label={`移除标签 ${p.name}`}
                  >
                    <XIcon className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>
      ) : (
        <div
          role="alert"
          className="flex items-center gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>当前无活跃会话，无法配置知识范围</span>
        </div>
      )}

      {/* Temporary Session Warning */}
      {isHistoryDisabled && (
        <div
          role="alert"
          className="flex items-center gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>临时会话不保存知识范围（仅在开启保存历史记录时生效）</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-center gap-1.5 truncate">
            <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 rounded p-0.5 text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-900/50"
            title="关闭提示"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Success Notification */}
      {successMessage && (
        <div
          role="status"
          className="flex items-center justify-between border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <div className="flex items-center gap-1.5 truncate">
            <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="truncate">{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="shrink-0 rounded p-0.5 text-emerald-600 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
            title="关闭提示"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Search Bar */}
      {actionableProjects.length > 2 && (
        <div className="border-b border-neutral-100 px-3 py-1.5 dark:border-neutral-800/80">
          <div className="relative flex items-center">
            <SearchIcon className="absolute left-2.5 h-3.5 w-3.5 text-neutral-400" />
            <input
              type="text"
              placeholder="搜索项目…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-md bg-neutral-100 py-1 pl-8 pr-7 text-xs text-neutral-800 placeholder:text-neutral-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 dark:bg-neutral-800 dark:text-neutral-200 dark:placeholder:text-neutral-500 dark:focus:bg-neutral-700"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
                title="清空搜索"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Projects List */}
      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {loadingProjects ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-neutral-400 space-y-2">
            <RefreshIcon className="h-4 w-4 animate-spin text-blue-500" />
            <span>加载项目列表中…</span>
          </div>
        ) : actionableProjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 text-neutral-400 dark:bg-neutral-800">
              <FolderIcon className="h-5 w-5" />
            </div>
            <p className="mt-2 text-xs font-medium text-neutral-700 dark:text-neutral-300">暂无项目</p>
            <p className="mt-0.5 text-[11px] text-neutral-400">
              可在项目管理器中创建项目后再配置知识范围
            </p>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="py-8 text-center text-xs text-neutral-400">
            未找到名称匹配「{searchQuery}」的项目
          </div>
        ) : (
          filteredProjects.map((p) => {
            const isSelected = effectiveProjectIdsSet.has(p.id);
            const isActionLoading = actionLoadingProjectId === p.id;

            return (
              <div
                key={p.id}
                className="group flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-2 text-xs transition hover:border-neutral-200/80 hover:bg-neutral-50/80 dark:hover:border-neutral-800 dark:hover:bg-neutral-800/60"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <FolderIcon
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 transition-colors ${
                      isSelected
                        ? 'text-blue-500'
                        : 'text-neutral-400 group-hover:text-neutral-600 dark:group-hover:text-neutral-300'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-neutral-800 dark:text-neutral-200">
                      {p.name}
                    </div>
                    {p.description && (
                      <div className="truncate text-[11px] text-neutral-400 dark:text-neutral-500">
                        {p.description}
                      </div>
                    )}
                  </div>
                </div>

                <div className="shrink-0">
                  {isSelected ? (
                    <button
                      type="button"
                      disabled={!canMutate}
                      onClick={() => handleRemoveProject(p)}
                      className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 transition hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
                      title={`从知识范围移除「${p.name}」`}
                      aria-label={`移除 ${p.name}`}
                    >
                      {isActionLoading ? (
                        <>
                          <RefreshIcon className="h-3 w-3 animate-spin" />
                          <span>处理中…</span>
                        </>
                      ) : (
                        <>
                          <CheckIcon className="h-3 w-3" />
                          <span>已选</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!canMutate}
                      onClick={() => handleAddProject(p)}
                      className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition hover:bg-blue-50 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                      title={`加入知识范围「${p.name}」`}
                      aria-label={`加入 ${p.name}`}
                    >
                      {isActionLoading ? (
                        <>
                          <RefreshIcon className="h-3 w-3 animate-spin" />
                          <span>处理中…</span>
                        </>
                      ) : (
                        <>
                          <PlusIcon className="h-3 w-3" />
                          <span>加入范围</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
