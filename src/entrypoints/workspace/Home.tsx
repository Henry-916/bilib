import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Source } from '@/core/domain';
import type { VideoInfo } from '@/core/transcript';
import {
  send,
  type Conversation,
  type SourceKnowledgeStatus,
  type ProjectKnowledgeSummary,
} from '@/core/messaging';
import { KNOWLEDGE_READINESS_LABEL, type KnowledgeReadiness } from '@/core/knowledge-readiness';
import type { Route } from '@/ui/useHashRoute';
import { ContextPill } from '@/ui/components/ContextPill';
import { formatDate } from './formatDate';
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import {
  FolderIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshIcon,
  VideoIcon,
} from './icons';

export const BADGE_CLASS: Record<KnowledgeReadiness, string> = {
  ready: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  pending: 'bg-neutral-100 text-neutral-600 ring-neutral-500/20 dark:bg-neutral-800 dark:text-neutral-300',
  indexing: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  failed: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/50 dark:text-red-300',
  'needs-source-content': 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-950/50 dark:text-amber-300',
};

export interface ActiveTabProbeState {
  loading: boolean;
  video: VideoInfo | null;
  supported: boolean;
  disabledReason: string | null;
}

function isExtensionPage(url?: string): boolean {
  if (!url) return false;
  if (
    url.startsWith('chrome-extension://') ||
    url.startsWith('chrome://') ||
    url.startsWith('moz-extension://') ||
    url.startsWith('about:')
  ) {
    return true;
  }
  if (typeof chrome !== 'undefined') {
    if (chrome.runtime?.id && url.includes(chrome.runtime.id)) {
      return true;
    }
    if (typeof chrome.runtime?.getURL === 'function') {
      try {
        const extBase = chrome.runtime.getURL('');
        if (extBase && url.startsWith(extBase)) return true;
      } catch {
        // ignore
      }
    }
  }
  return (
    url.includes('workspace.html') ||
    url.includes('options.html') ||
    url.includes('sidepanel.html') ||
    url.includes('offscreen.html')
  );
}

function isLikelyVideoUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.includes('youtube.com/watch') ||
    url.includes('youtube.com/shorts') ||
    url.includes('youtu.be/') ||
    url.includes('bilibili.com/video') ||
    url.includes('bilibili.com/bangumi')
  );
}

export function useActiveTabProbe() {
  const [probeState, setProbeState] = useState<ActiveTabProbeState>({
    loading: true,
    video: null,
    supported: false,
    disabledReason: null,
  });
  const mountedRef = useRef(true);
  const probeSeqRef = useRef(0);

  const probe = useCallback(async () => {
    const probeToken = ++probeSeqRef.current;
    setProbeState((prev) => ({ ...prev, loading: true, disabledReason: null }));

    if (typeof chrome === 'undefined' || !chrome?.tabs?.query) {
      if (mountedRef.current && probeToken === probeSeqRef.current) {
        setProbeState({
          loading: false,
          video: null,
          supported: false,
          disabledReason: '当前环境不支持标签页检测',
        });
      }
      return;
    }

    try {
      // 1. Query active tab in current window first
      const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!mountedRef.current || probeToken !== probeSeqRef.current) return;

      const activeTab = activeTabs?.[0];

      // If active tab exists and is NOT the extension's own workspace/options/extension page, prefer it!
      if (activeTab && typeof activeTab.id === 'number' && !isExtensionPage(activeTab.url)) {
        const videoState = await send({ type: 'GET_VIDEO_STATE', tabId: activeTab.id });
        if (!mountedRef.current || probeToken !== probeSeqRef.current) return;

        if (!videoState || !videoState.video) {
          setProbeState({
            loading: false,
            video: null,
            supported: false,
            disabledReason: '当前页面无可用视频',
          });
          return;
        }

        const v = videoState.video;
        const isSupported = v.tid === 'youtube' || v.tid === 'bilibili';
        if (!isSupported) {
          setProbeState({
            loading: false,
            video: v,
            supported: false,
            disabledReason: '仅支持 YouTube 与 Bilibili 视频',
          });
          return;
        }

        setProbeState({
          loading: false,
          video: v,
          supported: true,
          disabledReason: null,
        });
        return;
      }

      // 2. Otherwise (active tab is extension page, or absent): inspect other tabs and choose a supported YouTube/Bilibili candidate
      const allTabs = await chrome.tabs.query({});
      if (!mountedRef.current || probeToken !== probeSeqRef.current) return;

      const candidateTabs = (allTabs || []).filter(
        (t): t is chrome.tabs.Tab & { id: number } =>
          typeof t.id === 'number' && !isExtensionPage(t.url),
      );

      // Sort candidate tabs: likely video sites first, then active tabs, then by lastAccessed
      candidateTabs.sort((a, b) => {
        const aVideo = isLikelyVideoUrl(a.url) ? 1 : 0;
        const bVideo = isLikelyVideoUrl(b.url) ? 1 : 0;
        if (aVideo !== bVideo) return bVideo - aVideo;

        const aActive = a.active ? 1 : 0;
        const bActive = b.active ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;

        return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
      });

      let firstUnsupportedVideo: VideoInfo | null = null;
      let foundSupported = false;

      for (const candidate of candidateTabs.slice(0, 10)) {
        if (!mountedRef.current || probeToken !== probeSeqRef.current) return;
        try {
          const state = await send({ type: 'GET_VIDEO_STATE', tabId: candidate.id });
          if (!mountedRef.current || probeToken !== probeSeqRef.current) return;

          if (state && state.video) {
            const v = state.video;
            if (v.tid === 'youtube' || v.tid === 'bilibili') {
              setProbeState({
                loading: false,
                video: v,
                supported: true,
                disabledReason: null,
              });
              foundSupported = true;
              break;
            } else if (!firstUnsupportedVideo) {
              firstUnsupportedVideo = v;
            }
          }
        } catch {
          // Continue checking remaining candidate tabs
        }
      }

      if (!mountedRef.current || probeToken !== probeSeqRef.current) return;

      if (!foundSupported) {
        if (firstUnsupportedVideo) {
          setProbeState({
            loading: false,
            video: firstUnsupportedVideo,
            supported: false,
            disabledReason: '仅支持 YouTube 与 Bilibili 视频',
          });
        } else if (candidateTabs.length === 0 && (!activeTab || typeof activeTab.id !== 'number')) {
          setProbeState({
            loading: false,
            video: null,
            supported: false,
            disabledReason: '未找到活动标签页',
          });
        } else {
          setProbeState({
            loading: false,
            video: null,
            supported: false,
            disabledReason: '当前页面无可用视频',
          });
        }
      }
    } catch {
      if (mountedRef.current && probeToken === probeSeqRef.current) {
        setProbeState({
          loading: false,
          video: null,
          supported: false,
          disabledReason: '检测当前标签页视频失败',
        });
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void probe();

    const handleTabActivated = () => {
      void probe();
    };

    const handleTabUpdated = (_tabId: number, changeInfo?: chrome.tabs.TabChangeInfo) => {
      if (!changeInfo || changeInfo.status === 'complete' || changeInfo.url) {
        void probe();
      }
    };

    const tabsApi = typeof chrome !== 'undefined' ? chrome.tabs : undefined;

    if (tabsApi?.onActivated) {
      try {
        tabsApi.onActivated.addListener(handleTabActivated);
      } catch {
        // Guarded against environments with restricted listener access
      }
    }

    if (tabsApi?.onUpdated) {
      try {
        tabsApi.onUpdated.addListener(handleTabUpdated);
      } catch {
        // Guarded against environments with restricted listener access
      }
    }

    return () => {
      mountedRef.current = false;
      if (tabsApi?.onActivated) {
        try {
          tabsApi.onActivated.removeListener(handleTabActivated);
        } catch {
          // defensive
        }
      }
      if (tabsApi?.onUpdated) {
        try {
          tabsApi.onUpdated.removeListener(handleTabUpdated);
        } catch {
          // defensive
        }
      }
    };
  }, [probe]);

  return { ...probeState, refreshProbe: probe };
}

export interface ProjectExtraInfo {
  sources: Source[];
  summary: ProjectKnowledgeSummary | null;
  statusById: Record<string, SourceKnowledgeStatus>;
}

export interface HomeProps {
  projects: Project[];
  conversations: Conversation[];
  onNavigate: (route: Route) => void;
  onCreateProject: () => void;
  onRefresh?: () => void;
  focusedProjectId?: string | null;
  currentKnowledge?: ReturnType<typeof useProjectKnowledgeStatus>;
}

export function Home({
  projects,
  conversations,
  onNavigate,
  onCreateProject,
  onRefresh,
  focusedProjectId,
  currentKnowledge,
}: HomeProps) {
  const activeTab = useActiveTabProbe();

  const [projectDetails, setProjectDetails] = useState<Record<string, ProjectExtraInfo>>({});
  const detailsSeqRef = useRef(0);
  const mountedRef = useRef(true);

  // Import flow state
  const [isChooserOpen, setIsChooserOpen] = useState(false);
  const [chosenProjectId, setChosenProjectId] = useState<string>('');
  const [targetVideoSnapshot, setTargetVideoSnapshot] = useState<VideoInfo | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importOpSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProjectDetails = useCallback(async () => {
    const seq = ++detailsSeqRef.current;
    if (projects.length === 0) {
      setProjectDetails({});
      return;
    }

    try {
      const results = await Promise.all(
        projects.map(async (p) => {
          try {
            const isManagedByWorkspace = Boolean(
              currentKnowledge && focusedProjectId && p.id === focusedProjectId,
            );
            const [sources, statusRes] = await Promise.all([
              send({ type: 'GET_PROJECT_SOURCES', projectId: p.id }).catch(() => [] as Source[]),
              isManagedByWorkspace
                ? Promise.resolve(null)
                : send({ type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', projectId: p.id }).catch(() => null),
            ]);

            const validSources = Array.isArray(sources) ? sources : [];
            const statusById: Record<string, SourceKnowledgeStatus> =
              isManagedByWorkspace && currentKnowledge?.state?.byId
                ? { ...currentKnowledge.state.byId }
                : {};
            let summary: ProjectKnowledgeSummary | null = isManagedByWorkspace
              ? currentKnowledge?.state?.summary ?? null
              : null;

            if (statusRes && statusRes.ok && Array.isArray(statusRes.sources)) {
              for (const s of statusRes.sources) {
                statusById[s.sourceId] = s;
              }
              summary = statusRes.summary ?? null;
            }

            return {
              projectId: p.id,
              sources: validSources,
              summary,
              statusById,
            };
          } catch {
            return {
              projectId: p.id,
              sources: [],
              summary: null,
              statusById: {},
            };
          }
        }),
      );

      if (!mountedRef.current || seq !== detailsSeqRef.current) return;

      const map: Record<string, ProjectExtraInfo> = {};
      for (const res of results) {
        map[res.projectId] = res;
      }
      setProjectDetails(map);
    } catch {
      // Guarded against transient IPC failures
    }
  }, [projects, focusedProjectId, currentKnowledge]);

  useEffect(() => {
    void loadProjectDetails();
  }, [loadProjectDetails]);

  // Sync active project knowledge state changes
  useEffect(() => {
    if (currentKnowledge?.state) {
      const { projectId, byId, summary } = currentKnowledge.state;
      setProjectDetails((prev) => {
        const existing = prev[projectId];
        if (!existing) return prev;
        return {
          ...prev,
          [projectId]: {
            ...existing,
            summary,
            statusById: { ...existing.statusById, ...byId },
          },
        };
      });
    }
  }, [currentKnowledge?.state]);

  // Set default chosen project when chooser opens
  useEffect(() => {
    if (isChooserOpen && projects[0] && !chosenProjectId) {
      setChosenProjectId(projects[0].id);
    }
  }, [isChooserOpen, projects, chosenProjectId]);

  const handleConfirmImport = async (targetProjectId: string) => {
    const videoToImport = targetVideoSnapshot;
    if (!videoToImport || isImporting) return;
    const opGen = ++importOpSeqRef.current;
    setIsImporting(true);
    setImportError(null);
    setImportSuccess(null);

    try {
      // 1. ADD_VIDEO_TO_PROJECT
      const source = await send({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: targetProjectId,
        video: videoToImport,
      });

      if (!mountedRef.current || opGen !== importOpSeqRef.current) return;

      if (!source || !source.id) {
        throw new Error('添加视频到项目失败');
      }

      // 2. Trigger single-source IMPORT_PROJECT_SOURCE workflow with unique operationId
      const operationId = `home-import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const importRes = await send({
        type: 'IMPORT_PROJECT_SOURCE',
        operationId,
        projectId: targetProjectId,
        sourceId: source.id,
      });

      if (!mountedRef.current || opGen !== importOpSeqRef.current) return;

      if (importRes && typeof importRes === 'object' && importRes.ok === false) {
        const msg =
          (importRes as { error?: string }).error ||
          (importRes as { reason?: string }).reason ||
          '建立索引失败';
        setImportError(`导入失败：${msg}`);
      } else {
        setImportSuccess('导入成功！已加入项目并建立索引');
        setIsChooserOpen(false);
        setTargetVideoSnapshot(null);
        onRefresh?.();
        void loadProjectDetails();
      }
    } catch (err) {
      if (!mountedRef.current || opGen !== importOpSeqRef.current) return;
      setImportError(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (mountedRef.current && opGen === importOpSeqRef.current) {
        setIsImporting(false);
      }
    }
  };

  // Continue Learning: Union of loaded conversations and deduplicated project sources
  const continueItems = useMemo(() => {
    const sourceMap = new Map<
      string,
      {
        source: Source;
        owningProjects: Project[];
        readiness: KnowledgeReadiness;
      }
    >();

    for (const project of projects) {
      const info = projectDetails[project.id];
      if (!info) continue;
      for (const src of info.sources) {
        const existing = sourceMap.get(src.id);
        const readiness = info.statusById[src.id]?.readiness ?? 'pending';
        if (existing) {
          if (!existing.owningProjects.some((p) => p.id === project.id)) {
            existing.owningProjects.push(project);
          }
          if (readiness === 'ready') {
            existing.readiness = 'ready';
          }
        } else {
          sourceMap.set(src.id, {
            source: src,
            owningProjects: [project],
            readiness,
          });
        }
      }
    }

    type ContinueItemUnion =
      | {
          kind: 'conversation';
          id: string;
          title: string;
          updatedAt: number;
          projectNames: string[];
        }
      | {
          kind: 'source';
          id: string;
          title: string;
          updatedAt: number;
          routeProjectId: string;
          projectNames: string[];
          readiness: KnowledgeReadiness;
        };

    const items: ContinueItemUnion[] = [];

    for (const conv of conversations) {
      const projectNames = (conv.projectIds || [])
        .map((id) => projects.find((p) => p.id === id)?.name)
        .filter((name): name is string => Boolean(name));

      items.push({
        kind: 'conversation',
        id: conv.id,
        title: conv.title || '未命名会话',
        updatedAt: conv.updatedAt || conv.createdAt || 0,
        projectNames,
      });
    }

    for (const { source, owningProjects, readiness } of sourceMap.values()) {
      const sortedProjects = [...owningProjects].sort((a, b) => a.id.localeCompare(b.id));
      const routeProjectId = sortedProjects[0]?.id || '';
      const projectNames = sortedProjects.map((p) => p.name);

      items.push({
        kind: 'source',
        id: source.id,
        title: source.title || '未知视频',
        updatedAt: source.updatedAt || source.createdAt || 0,
        routeProjectId,
        projectNames,
        readiness,
      });
    }

    // Sort by updatedAt descending
    items.sort((a, b) => b.updatedAt - a.updatedAt);

    // Capped at 4, never padded
    return items.slice(0, 4);
  }, [projects, conversations, projectDetails]);

  return (
    <div
      data-testid="workspace-home"
      data-test-alias="empty-detail-placeholder"
      className="flex-1 min-h-0 overflow-y-auto p-6 md:p-8 space-y-8"
    >
      <div data-testid="empty-detail-placeholder" className="sr-only" aria-hidden="true" />
      {/* Zone 1: Top Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-neutral-100 dark:border-neutral-800">
        <div>
          <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
            工作区
          </h1>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            汇聚视频知识库与智能对话，随时继续你的学习
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="home-create-project-btn"
            onClick={onCreateProject}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-blue-700"
          >
            <PlusIcon className="h-4 w-4" />
            <span>新建项目</span>
          </button>
          <div className="flex flex-col items-start sm:items-end">
            <button
              type="button"
              data-testid="home-import-active-tab-btn"
              disabled={!activeTab.supported || activeTab.loading || isImporting}
              onClick={() => {
                if (activeTab.supported && activeTab.video) {
                  setTargetVideoSnapshot(activeTab.video);
                  setChosenProjectId(projects[0]?.id || '');
                  setIsChooserOpen(true);
                }
              }}
              title={activeTab.disabledReason ?? '导入当前活动标签页的视频'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3.5 py-2 text-xs font-medium text-neutral-700 shadow-xs transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-750"
            >
              <VideoIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span>导入当前标签页</span>
            </button>
            {!activeTab.supported && activeTab.disabledReason && (
              <span
                data-testid="home-import-disabled-reason"
                className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500"
              >
                {activeTab.disabledReason}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Import Feedback Banner */}
      {(isImporting || importSuccess || importError) && (
        <div className="space-y-2">
          {isImporting && (
            <div
              data-testid="home-import-status"
              className="flex items-center gap-2 rounded-lg bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
            >
              <RefreshIcon className="h-4 w-4 animate-spin" />
              <span>正在导入视频并建立知识库索引…</span>
            </div>
          )}
          {importSuccess && (
            <div
              data-testid="home-import-success"
              className="flex items-center justify-between rounded-lg bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <span>{importSuccess}</span>
              <button
                type="button"
                onClick={() => setImportSuccess(null)}
                className="text-xs text-emerald-700 hover:text-emerald-900 dark:text-emerald-300"
              >
                ✕
              </button>
            </div>
          )}
          {importError && (
            <div
              data-testid="home-import-error"
              className="flex items-center justify-between rounded-lg bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 dark:bg-red-950/50 dark:text-red-300"
            >
              <span>{importError}</span>
              <button
                type="button"
                onClick={() => setImportError(null)}
                className="text-xs text-red-700 hover:text-red-900 dark:text-red-300"
              >
                ✕
              </button>
            </div>
          )}
        </div>
      )}

      {/* Zone 2: 继续学习 (Conditional, hidden when empty) */}
      {continueItems.length > 0 && (
        <section data-testid="home-continue-learning-section" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
              继续学习
            </h2>
            <span className="text-[11px] text-neutral-400">最近更新的会话与来源</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {continueItems.map((item) => {
              if (item.kind === 'conversation') {
                return (
                  <button
                    key={`c-${item.id}`}
                    type="button"
                    data-testid={`home-continue-conversation-${item.id}`}
                    onClick={() => onNavigate({ type: 'conversation', id: item.id })}
                    className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-3.5 text-left shadow-xs transition hover:border-purple-300 hover:bg-purple-50/20 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-purple-800 dark:hover:bg-purple-950/20"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5 text-xs text-purple-600 dark:text-purple-400">
                          <MessageSquareIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="font-medium">会话</span>
                        </div>
                        <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                          {formatDate(item.updatedAt)}
                        </span>
                      </div>
                      <h4
                        className="mt-2 text-xs font-semibold text-neutral-800 line-clamp-2 dark:text-neutral-200"
                        title={item.title}
                      >
                        {item.title}
                      </h4>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1">
                      {item.projectNames.length > 0 ? (
                        item.projectNames.map((name, idx) => (
                          <ContextPill
                            key={idx}
                            label={name}
                            tone="primary"
                            icon={<FolderIcon className="h-2.5 w-2.5" />}
                          />
                        ))
                      ) : (
                        <ContextPill label="全部会话" tone="neutral" />
                      )}
                    </div>
                  </button>
                );
              }

              return (
                <button
                  key={`s-${item.id}`}
                  type="button"
                  data-testid={`home-continue-source-${item.id}`}
                  onClick={() =>
                    onNavigate({
                      type: 'source',
                      projectId: item.routeProjectId,
                      sourceId: item.id,
                    })
                  }
                  className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-3.5 text-left shadow-xs transition hover:border-blue-300 hover:bg-blue-50/20 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-blue-800 dark:hover:bg-blue-950/20"
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400">
                        <VideoIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="font-medium">视频</span>
                      </div>
                      <span
                        className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset ${BADGE_CLASS[item.readiness]}`}
                      >
                        {KNOWLEDGE_READINESS_LABEL[item.readiness]}
                      </span>
                    </div>
                    <h4
                      className="mt-2 text-xs font-semibold text-neutral-800 line-clamp-2 dark:text-neutral-200"
                      title={item.title}
                    >
                      {item.title}
                    </h4>
                  </div>
                  <div className="mt-3 flex items-center gap-1 text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                    <FolderIcon className="h-3 w-3 shrink-0" />
                    <span className="truncate" title={item.projectNames.join('、')}>
                      {item.projectNames.join('、')}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Zone 3: 我的项目 Grid */}
      <section data-testid="home-my-projects-section" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
            我的项目
          </h2>
          <span className="text-xs text-neutral-400">共 {projects.length} 个知识库</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
          {projects.map((project) => {
            const extra = projectDetails[project.id];
            const sourceCount = extra?.sources.length ?? 0;
            const summary = extra?.summary;

            let readinessText = '暂无来源';
            if (sourceCount > 0) {
              if (summary) {
                readinessText = `${summary.ready} 个可检索 · ${summary.pending + summary.failed + summary.indexing} 个待处理`;
              } else {
                readinessText = `${sourceCount} 个来源`;
              }
            }

            return (
              <button
                key={project.id}
                type="button"
                data-testid={`home-project-card-${project.id}`}
                onClick={() => onNavigate({ type: 'project', id: project.id })}
                className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-4 text-left shadow-xs transition hover:border-blue-300 hover:bg-blue-50/10 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-blue-800"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                      <FolderIcon className="h-4 w-4" />
                    </div>
                    <span
                      data-testid={`home-project-sources-count-${project.id}`}
                      className="text-xs text-neutral-500 dark:text-neutral-400"
                    >
                      {`${sourceCount} 个来源`}
                    </span>
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                    {project.name}
                  </h3>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 line-clamp-2">
                    {project.description || '暂无项目描述'}
                  </p>
                </div>
                <div
                  data-testid={`home-project-readiness-${project.id}`}
                  className="mt-4 pt-2.5 border-t border-neutral-100 dark:border-neutral-800 text-[11px] text-neutral-500 dark:text-neutral-400"
                >
                  {readinessText}
                </div>
              </button>
            );
          })}

          {/* Trailing + create card */}
          <button
            type="button"
            data-testid="home-create-project-card"
            onClick={onCreateProject}
            className="flex min-h-[140px] flex-col items-center justify-center rounded-xl border-2 border-dashed border-neutral-200 p-4 text-center transition hover:border-blue-500 hover:bg-blue-50/20 dark:border-neutral-800 dark:hover:border-blue-500 dark:hover:bg-blue-950/20 group"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-100 text-neutral-500 transition group-hover:bg-blue-100 group-hover:text-blue-600 dark:bg-neutral-800 dark:text-neutral-400 dark:group-hover:bg-blue-900 dark:group-hover:text-blue-300">
              <PlusIcon className="h-5 w-5" />
            </div>
            <span className="mt-2 text-xs font-semibold text-neutral-700 transition group-hover:text-blue-600 dark:text-neutral-300 dark:group-hover:text-blue-400">
              + 新建项目
            </span>
            <span className="mt-0.5 text-[11px] text-neutral-400">
              创建新的知识库
            </span>
          </button>

          {/* Legacy semantic testid when projects is empty */}
          {projects.length === 0 && (
            <button
              type="button"
              data-testid="placeholder-create-project-btn"
              onClick={onCreateProject}
              className="sr-only"
              aria-hidden="true"
            >
              新建项目
            </button>
          )}
        </div>
      </section>

      {/* Project Chooser Modal for Current Tab Import */}
      {isChooserOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="project-chooser-title"
          data-testid="home-project-chooser-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
            <h3
              id="project-chooser-title"
              className="text-sm font-semibold text-neutral-900 dark:text-neutral-100"
            >
              导入当前视频到项目
            </h3>
            {targetVideoSnapshot && (
              <div className="mt-2.5 rounded-lg bg-neutral-50 p-2.5 dark:bg-neutral-800/60 text-xs">
                <p
                  className="font-medium text-neutral-800 dark:text-neutral-200 truncate"
                  title={targetVideoSnapshot.title}
                >
                  {targetVideoSnapshot.title}
                </p>
                <p className="mt-1 text-[11px] text-neutral-400 truncate">
                  {targetVideoSnapshot.tid === 'bilibili' ? 'Bilibili' : 'YouTube'} · {targetVideoSnapshot.url}
                </p>
              </div>
            )}

            <div className="mt-4">
              {projects.length === 0 ? (
                <div className="py-3 text-center text-xs text-neutral-500">
                  <p>暂无可用项目，请先创建知识库项目</p>
                  <button
                    type="button"
                    onClick={() => {
                      setIsChooserOpen(false);
                      setTargetVideoSnapshot(null);
                      onCreateProject();
                    }}
                    className="mt-3 inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    <span>新建项目</span>
                  </button>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="project-select"
                    className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                  >
                    选择目标项目：
                  </label>
                  <select
                    id="project-select"
                    data-testid="home-project-chooser-select"
                    value={chosenProjectId}
                    onChange={(e) => setChosenProjectId(e.target.value)}
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-800 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {importError && (
              <div
                role="alert"
                data-testid="home-import-modal-error"
                className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
              >
                {importError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="home-project-chooser-cancel"
                disabled={isImporting}
                onClick={() => {
                  setIsChooserOpen(false);
                  setTargetVideoSnapshot(null);
                  setImportError(null);
                }}
                className="rounded-lg px-3 py-1.5 text-xs text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                取消
              </button>
              {projects.length > 0 && (
                <button
                  type="button"
                  data-testid="home-project-chooser-confirm"
                  disabled={isImporting || !chosenProjectId}
                  onClick={() => void handleConfirmImport(chosenProjectId)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isImporting ? (
                    <>
                      <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
                      <span>导入中…</span>
                    </>
                  ) : (
                    <span>确认导入</span>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
