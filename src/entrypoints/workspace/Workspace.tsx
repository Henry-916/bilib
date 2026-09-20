import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Source } from '@/core/domain';
import { send, type Conversation, type Theme } from '@/core/messaging';
import { downloadFile, exportConversationMarkdown } from '@/core/export';
import { useChat } from '@/entrypoints/sidepanel/useChat';
import { useConversations } from '@/entrypoints/sidepanel/useConversations';
import { useProjects, type Project } from '@/entrypoints/sidepanel/useProjects';
import { DownloadIcon, EditIcon, TrashIcon } from '@/entrypoints/sidepanel/icons';
import { useTheme } from '@/ui/useTheme';
import { useHashRoute, type Route } from '@/ui/useHashRoute';
import { ContextPill, TreeNode, CollapsibleSection } from '@/ui/components';
import { ConfirmAction } from './ConfirmAction';
import { ProjectKnowledgeSummaryLine } from './SourceKnowledge';
import { useWorkspaceSearch } from './useWorkspaceSearch';
import { WorkspaceSearchResults, type SourceContextChooser } from './WorkspaceSearchResults';
import { handleReferenceTimeAction } from '@/entrypoints/sidepanel/ReferenceList';
import type { WorkspaceSearchKnowledgeHit } from '@/core/messaging';
import { loadTranscriptFromDB } from '@/core/repositories/transcripts';
import { formatTimestamp, type Transcript } from '@/core/transcript';
import { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import { useProjectImportJob } from './useProjectImportJob';
import { useProjectKnowledgeExplorer } from './useProjectKnowledgeExplorer';
import { ProjectKnowledgeExplorer } from './ProjectKnowledgeExplorer';
import { WorkspaceConversationChat } from './WorkspaceConversationChat';
import { ContextRail } from './ContextRail';
import { Home } from './Home';
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  MessageSquareIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SunIcon,
  SystemIcon,
  VideoIcon,
} from './icons';

export type NavSelection =
  | { type: 'project'; id: string }
  | { type: 'source'; projectId: string; sourceId: string }
  | { type: 'conversation'; id: string }
  | null;

import { formatDate } from './formatDate';
export { formatDate };

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Result-shaped mutation replies carry failures inline instead of throwing. */
function assertOkReply(reply: unknown, fallback: string): void {
  if (reply && typeof reply === 'object' && (reply as { ok?: unknown }).ok === true) return;
  const error = reply && typeof reply === 'object' ? (reply as { error?: unknown }).error : undefined;
  throw new Error(typeof error === 'string' && error ? error : fallback);
}

const THEME_CYCLE: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (next: Theme) => void }) {
  return (
    <button
      type="button"
      className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
      title={`主题：${THEME_LABEL[theme]}，点击切换`}
      aria-label={`主题：${THEME_LABEL[theme]}`}
      onClick={() => onChange(THEME_CYCLE[theme])}
    >
      {theme === 'light' ? (
        <SunIcon className="h-4 w-4" />
      ) : theme === 'dark' ? (
        <MoonIcon className="h-4 w-4" />
      ) : (
        <SystemIcon className="h-4 w-4" />
      )}
    </button>
  );
}

export function Workspace() {
  const [theme, setTheme] = useTheme();

  // Pure no-current-video context
  const projects = useProjects(null);
  const conversations = useConversations(null, { saveHistory: true });

  const { route, navigate } = useHashRoute();

  const routeRef = useRef(route);
  routeRef.current = route;

  const navSelection = useMemo<NavSelection>(() => {
    if (route.type === 'project') {
      return { type: 'project', id: route.id };
    }
    if (route.type === 'conversation') {
      return { type: 'conversation', id: route.id };
    }
    if (route.type === 'source') {
      return { type: 'source', projectId: route.projectId, sourceId: route.sourceId };
    }
    return null;
  }, [route]);

  // Sync selectedConversation with conversations.select
  useEffect(() => {
    if (route.type === 'conversation') {
      conversations.select(route.id);
    }
  }, [route, conversations.select]);

  // Creating project conversation state
  const [isCreatingConv, setIsCreatingConv] = useState(false);
  const [createConvError, setCreateConvError] = useState<string | null>(null);

  const selectedProject =
    navSelection?.type === 'project'
      ? projects.projects.find((p) => p.id === navSelection.id) ?? null
      : navSelection?.type === 'source'
        ? projects.projects.find((p) => p.id === navSelection.projectId) ?? null
        : null;

  const selectedConversation =
    navSelection?.type === 'conversation'
      ? conversations.conversations.find((c) => c.id === navSelection.id) ?? null
      : null;

  // User-focused project override for right rail sources and project management
  const [userFocusedProjectId, setUserFocusedProjectId] = useState<string | null>(null);
  // Source selection bound strictly to project identity to prevent cross-project false highlight
  const [selectedSource, setSelectedSource] = useState<{ projectId: string; sourceId: string } | null>(null);

  const effectiveProjectId = useMemo(() => {
    if (route.type === 'source') {
      return route.projectId;
    }
    if (navSelection?.type === 'project') {
      return navSelection.id;
    }
    if (userFocusedProjectId && projects.projects.some((p) => p.id === userFocusedProjectId)) {
      return userFocusedProjectId;
    }
    if (selectedConversation?.projectIds?.[0]) {
      const matched = projects.projects.find((p) => p.id === selectedConversation.projectIds[0]);
      if (matched) return matched.id;
    }
    return projects.projects[0]?.id ?? null;
  }, [route, navSelection, userFocusedProjectId, projects.projects, selectedConversation?.projectIds]);

  const activeSelectedSourceId = useMemo(() => {
    if (route.type === 'source') {
      return route.sourceId;
    }
    return selectedSource?.projectId === effectiveProjectId ? selectedSource.sourceId : null;
  }, [route, selectedSource, effectiveProjectId]);

  const projectConversations = useMemo(() => {
    if (!effectiveProjectId) return [];
    return conversations.conversations
      .filter((c) => Array.isArray(c.projectIds) && c.projectIds.includes(effectiveProjectId))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [effectiveProjectId, conversations.conversations]);

  const [readingConversationId, setReadingConversationId] = useState<string | null>(null);

  useEffect(() => {
    if (route.type === 'conversation') {
      setReadingConversationId(route.id);
    }
  }, [route]);

  const readingConversation = useMemo(() => {
    if (route.type !== 'source') return null;
    if (readingConversationId) {
      const found = conversations.conversations.find((c) => c.id === readingConversationId);
      if (found && (!effectiveProjectId || found.projectIds?.includes(effectiveProjectId))) {
        return found;
      }
    }
    return projectConversations[0] ?? null;
  }, [route.type, readingConversationId, conversations.conversations, effectiveProjectId, projectConversations]);

  const activeChatConversation = selectedConversation ?? readingConversation;

  // Single unconditional useChat instance owned by Workspace
  const chat = useChat(activeChatConversation?.id ?? null, null);

  const selectedProjectIdRef = useRef<string | null>(null);
  selectedProjectIdRef.current = effectiveProjectId;

  // Selected project sources state strictly bound to project identity
  const [sourcesState, setSourcesState] = useState<{ projectId: string; sources: Source[] } | null>(null);
  const [loadingSources, setLoadingSources] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const sourceReqGenRef = useRef(0);
  const isMountedRef = useRef(true);

  // Mount lifecycle: track mounted state and invalidate in-flight source requests on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sourceReqGenRef.current += 1;
    };
  }, []);

  const currentSources = useMemo(() => {
    if (!effectiveProjectId || sourcesState?.projectId !== effectiveProjectId) {
      return [];
    }
    return sourcesState.sources;
  }, [effectiveProjectId, sourcesState]);

  // The job hook re-reads Sources and readiness once a running job settles.
  const importJob = useProjectImportJob(effectiveProjectId, () => {
    const projectId = selectedProjectIdRef.current;
    if (!projectId) return;
    void loadProjectSources(projectId);
    void knowledge.refresh();
  });
  const workspaceSearch = useWorkspaceSearch();
  const knowledge = useProjectKnowledgeStatus(effectiveProjectId, {
    keepPolling: importJob.active,
  });

  // Load sources for a project with stale-response and unmount guards
  const loadProjectSources = useCallback(async (projectId: string) => {
    const currentGen = ++sourceReqGenRef.current;
    setLoadingSources(true);
    setSourcesError(null);
    try {
      const list = await send({ type: 'GET_PROJECT_SOURCES', projectId });
      if (
        !isMountedRef.current ||
        currentGen !== sourceReqGenRef.current ||
        selectedProjectIdRef.current !== projectId
      ) {
        return;
      }
      setSourcesState({ projectId, sources: Array.isArray(list) ? list : [] });
    } catch (err) {
      if (
        !isMountedRef.current ||
        currentGen !== sourceReqGenRef.current ||
        selectedProjectIdRef.current !== projectId
      ) {
        return;
      }
      setSourcesError(err instanceof Error ? err.message : String(err));
      setSourcesState({ projectId, sources: [] });
    } finally {
      if (isMountedRef.current && currentGen === sourceReqGenRef.current) {
        setLoadingSources(false);
      }
    }
  }, []);

  useEffect(() => {
    if (effectiveProjectId) {
      // Clear/gate immediately on focused Project change so stale old sources never render
      setSourcesState((prev) => (prev?.projectId === effectiveProjectId ? prev : null));
      setSourcesError(null);
      void loadProjectSources(effectiveProjectId);
    } else {
      sourceReqGenRef.current += 1;
      setSourcesState(null);
      setSourcesError(null);
      setLoadingSources(false);
    }
  }, [effectiveProjectId, loadProjectSources]);

  const explorer = useProjectKnowledgeExplorer(effectiveProjectId);

  const readingSource = useMemo(() => {
    if (route.type !== 'source') return null;
    return currentSources.find((s) => s.id === route.sourceId) ?? null;
  }, [route, currentSources]);

  useEffect(() => {
    if (route.type === 'source' && readingSource) {
      void explorer.openSource(readingSource.id, readingSource.title || '未知来源');
    }
  }, [route.type, readingSource?.id, readingSource?.title]);

  const [activeReadingTab, setActiveReadingTab] = useState<'transcript' | 'knowledge'>('transcript');
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const transcriptReqGenRef = useRef(0);

  useEffect(() => {
    if (route.type !== 'source' || !readingSource || !readingSource.video) {
      transcriptReqGenRef.current += 1;
      setTranscript(null);
      setTranscriptLoading(false);
      setTranscriptError(null);
      return;
    }

    const currentGen = ++transcriptReqGenRef.current;
    // Clear stale transcript before starting a new request
    setTranscript(null);
    setTranscriptLoading(true);
    setTranscriptError(null);

    const targetVideo = readingSource.video;

    Promise.resolve(loadTranscriptFromDB(targetVideo, undefined, undefined, 'original'))
      .then((loaded) => {
        if (!isMountedRef.current || currentGen !== transcriptReqGenRef.current) return;
        if (loaded) {
          // Verify a non-null transcript's tid and vid match the selected Source.video
          if (loaded.tid !== targetVideo.tid || loaded.vid !== targetVideo.vid) {
            setTranscript(null);
            setTranscriptError('字幕数据与当前视频来源不匹配');
            return;
          }
        }
        setTranscript(loaded);
      })
      .catch((err) => {
        if (!isMountedRef.current || currentGen !== transcriptReqGenRef.current) return;
        setTranscriptError(err instanceof Error ? err.message : String(err));
        setTranscript(null);
      })
      .finally(() => {
        if (isMountedRef.current && currentGen === transcriptReqGenRef.current) {
          setTranscriptLoading(false);
        }
      });
  }, [route.type, readingSource?.id, readingSource?.video?.tid, readingSource?.video?.vid]);

  // Responsive viewport width state
  const [viewportWidth, setViewportWidth] = useState<number>(() => {
    return typeof window !== 'undefined' && typeof window.innerWidth === 'number'
      ? window.innerWidth
      : 1440;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    const handleResize = () => {
      if (typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
        setViewportWidth(window.innerWidth);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => {
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', handleResize);
      }
    };
  }, []);

  // Left Nav collapse state: auto under 1024px, manual toggleable
  const [userNavOverride, setUserNavOverride] = useState<'expanded' | 'collapsed' | null>(null);
  const isNavCollapsed = userNavOverride === 'expanded' ? false : (userNavOverride === 'collapsed' ? true : viewportWidth < 1024);

  // Right Rail collapse state: auto under 1280px or reading mode, manual override stored in chrome.storage.local
  const [userRightRailOverride, setUserRightRailOverride] = useState<'expanded' | 'collapsed' | null>(null);
  const userRightRailOverrideRef = useRef(userRightRailOverride);
  userRightRailOverrideRef.current = userRightRailOverride;

  const clearStoredRightRail = useCallback(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      if (typeof chrome.storage.local.remove === 'function') {
        void chrome.storage.local.remove('ui.workspace.rightRail').catch(() => {});
      } else if (typeof chrome.storage.local.set === 'function') {
        void chrome.storage.local.set({ 'ui.workspace.rightRail': null }).catch(() => {});
      }
    }
  }, []);

  // Read initial rightRail state from chrome.storage.local and listen to changes
  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      void chrome.storage.local
        .get('ui.workspace.rightRail')
        .then((res) => {
          if (!isMountedRef.current) return;
          const val = res?.['ui.workspace.rightRail'];
          if (val === 'expanded' || val === true) {
            setUserRightRailOverride('expanded');
          } else if (val === 'collapsed' || val === false) {
            setUserRightRailOverride('collapsed');
          } else if (val && typeof val === 'object' && 'state' in val) {
            const state = (val as { state?: unknown }).state;
            if (state === 'expanded' || state === true) {
              setUserRightRailOverride('expanded');
            } else if (state === 'collapsed' || state === false) {
              setUserRightRailOverride('collapsed');
            }
          }
        })
        .catch(() => {});
    }

    const storageArea =
      typeof chrome !== 'undefined'
        ? chrome.storage?.local?.onChanged ?? chrome.storage?.onChanged
        : undefined;
    if (typeof chrome !== 'undefined' && storageArea?.addListener) {
      const handleStorage = (changes: Record<string, chrome.storage.StorageChange>, area?: string) => {
        if (area && area !== 'local') return;
        if (changes['ui.workspace.rightRail']) {
          const val = changes['ui.workspace.rightRail'].newValue;
          if (val === 'expanded' || val === true) {
            setUserRightRailOverride('expanded');
          } else if (val === 'collapsed' || val === false) {
            setUserRightRailOverride('collapsed');
          } else if (val && typeof val === 'object' && 'state' in val) {
            const state = (val as { state?: unknown }).state;
            if (state === 'expanded' || state === true) {
              setUserRightRailOverride('expanded');
            } else if (state === 'collapsed' || state === false) {
              setUserRightRailOverride('collapsed');
            }
          } else if (val === null || val === undefined) {
            setUserRightRailOverride(null);
          }
        }
      };
      storageArea.addListener(handleStorage);
      return () => {
        storageArea.removeListener(handleStorage);
      };
    }
  }, []);

  const isReadingMode = route.type === 'source';
  const isNarrow = viewportWidth < 1280;
  const currentAutoContext = `${isNarrow ? 'narrow' : 'wide'}:${isReadingMode ? 'reading' : 'normal'}`;
  const lastAutoContextRef = useRef(currentAutoContext);

  useEffect(() => {
    if (lastAutoContextRef.current !== currentAutoContext) {
      lastAutoContextRef.current = currentAutoContext;
      // Invalidate manual 'expanded' override when auto context changes so next auto context can collapse again
      if (userRightRailOverrideRef.current === 'expanded') {
        clearStoredRightRail();
      }
      setUserRightRailOverride((prev) => {
        return prev === 'expanded' ? null : prev;
      });
    }
  }, [currentAutoContext, clearStoredRightRail]);

  const isRightRailCollapsed = useMemo(() => {
    if (userRightRailOverride === 'expanded') return false;
    if (userRightRailOverride === 'collapsed') return true;
    return viewportWidth < 1280 || isReadingMode;
  }, [userRightRailOverride, viewportWidth, isReadingMode]);

  const handleToggleRightRail = useCallback((collapse: boolean) => {
    const nextOverride = collapse ? 'collapsed' : 'expanded';
    setUserRightRailOverride(nextOverride);
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
      void chrome.storage.local.set({ 'ui.workspace.rightRail': nextOverride }).catch(() => {});
    }
  }, []);

  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const toggleProjectExpand = useCallback((projectId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setExpandedProjects((prev) => ({
      ...prev,
      [projectId]: !(prev[projectId] ?? true),
    }));
  }, []);

  // Root list renders all conversations (全部会话)
  const rootConversations = conversations.conversations;

  const RECENT_OPEN_STORAGE_KEY = 'ui.workspace.recentOpen';
  const [recentOpen, setRecentOpen] = useState<boolean>(false);

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      void chrome.storage.local
        .get(RECENT_OPEN_STORAGE_KEY)
        .then((res) => {
          if (!isMountedRef.current) return;
          const val = res?.[RECENT_OPEN_STORAGE_KEY];
          if (typeof val === 'boolean') {
            setRecentOpen(val);
          }
        })
        .catch(() => {});
    }

    const storageArea = chrome?.storage?.local?.onChanged ?? chrome?.storage?.onChanged;
    if (typeof chrome !== 'undefined' && storageArea?.addListener) {
      const handleStorage = (changes: Record<string, chrome.storage.StorageChange>, area?: string) => {
        if (area && area !== 'local') return;
        if (changes[RECENT_OPEN_STORAGE_KEY]) {
          const val = changes[RECENT_OPEN_STORAGE_KEY].newValue;
          if (typeof val === 'boolean') {
            setRecentOpen(val);
          }
        }
      };
      storageArea.addListener(handleStorage);
      return () => {
        storageArea.removeListener(handleStorage);
      };
    }
  }, []);

  const toggleRecentOpen = useCallback(() => {
    setRecentOpen((prev) => {
      const next = !prev;
      if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
        void chrome.storage.local.set({ [RECENT_OPEN_STORAGE_KEY]: next }).catch(() => {});
      }
      return next;
    });
  }, []);

  const projectIdsSet = useMemo(
    () => new Set(projects.projects.map((p) => p.id)),
    [projects.projects],
  );

  const unassociatedConvs = useMemo(() => {
    return conversations.conversations
      .filter(
        (c) =>
          !Array.isArray(c.projectIds) ||
          c.projectIds.length === 0 ||
          !c.projectIds.some((pid) => projectIdsSet.has(pid)),
      )
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [conversations.conversations, projectIdsSet]);

  const recentConversations = useMemo(() => {
    return [...conversations.conversations]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 8);
  }, [conversations.conversations]);

  // Project Overview state (Phase 2 §2.3)
  const [overviewDraft, setOverviewDraft] = useState('');
  const [isCreatingOverviewConv, setIsCreatingOverviewConv] = useState(false);
  const [overviewComposerError, setOverviewComposerError] = useState<string | null>(null);
  const [overviewSummaries, setOverviewSummaries] = useState<Record<string, string>>({});
  const pendingInitialMessageRef = useRef<{ conversationId: string; text: string } | null>(null);

  // Top 5 project conversations
  const recentProjectConvs = useMemo(() => {
    if (!selectedProject) return [];
    return projectConversations.slice(0, 5);
  }, [projectConversations, selectedProject]);

  // Load first-message summary for top 5 project conversations using existing protocol
  useEffect(() => {
    let isMounted = true;
    for (const conv of recentProjectConvs) {
      if (!overviewSummaries[conv.id]) {
        void send({ type: 'GET_CONVERSATION_MESSAGES', conversationId: conv.id })
          .then((msgs) => {
            if (!isMounted || !Array.isArray(msgs) || msgs.length === 0) return;
            const firstUser = msgs.find((m) => m.role === 'user');
            const first = firstUser ?? msgs[0];
            if (first?.content) {
              const summary = first.content.split('\n')[0]?.trim() || first.content.trim();
              setOverviewSummaries((prev) => ({ ...prev, [conv.id]: summary }));
            }
          })
          .catch(() => {});
      }
    }
    return () => {
      isMounted = false;
    };
  }, [recentProjectConvs, overviewSummaries]);

  // Handle first message from overview composer: create -> select -> navigate -> send
  const handleOverviewComposerSend = async () => {
    const text = overviewDraft.trim();
    if (!text || !selectedProject || isCreatingOverviewConv) return;
    setIsCreatingOverviewConv(true);
    setOverviewComposerError(null);
    try {
      const title = text.slice(0, 30);
      const created = await send({
        type: 'CREATE_CONVERSATION',
        title,
        projectIds: [selectedProject.id],
      });
      if (!created || !created.id) {
        throw new Error('创建会话失败，未返回有效会话记录。');
      }
      setOverviewDraft('');
      pendingInitialMessageRef.current = { conversationId: created.id, text };
      try {
        await conversations.refresh();
      } catch {
        // Swallowed refresh error
      }
      conversations.select(created.id);
      navigate({ type: 'conversation', id: created.id }, { replace: true });
    } catch (err) {
      setOverviewComposerError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCreatingOverviewConv(false);
    }
  };

  // Dispatch initial message queued from Project Overview composer once conversation chat is restored
  useEffect(() => {
    if (
      pendingInitialMessageRef.current &&
      activeChatConversation?.id === pendingInitialMessageRef.current.conversationId &&
      chat.ready
    ) {
      const messageText = pendingInitialMessageRef.current.text;
      pendingInitialMessageRef.current = null;
      chat.send(null, messageText);
    }
  }, [activeChatConversation?.id, chat.ready, chat.send]);

  const overviewTotalSources = currentSources.length;
  const overviewIndexedSources = knowledge.state?.summary
    ? knowledge.state.summary.ready
    : currentSources.filter((s) => knowledge.state?.byId[s.id]?.readiness === 'ready').length;
  const overviewPendingSources = currentSources.filter((s) => {
    const readiness = knowledge.state?.byId[s.id]?.readiness;
    return readiness !== 'ready';
  });
  const overviewPendingCount = knowledge.state?.summary
    ? knowledge.state.summary.indexing + knowledge.state.summary.pending + knowledge.state.summary.failed
    : overviewPendingSources.length;
  const firstPendingSource = overviewPendingSources[0] ?? null;

  // Scope toggle handler with operation token + conversation ownership
  interface ActiveScopeOperation {
    conversationId: string;
    token: number;
  }

  const activeScopeOpRef = useRef<ActiveScopeOperation | null>(null);
  const scopeOpCounterRef = useRef(0);
  const [scopeActionError, setScopeActionError] = useState<string | null>(null);
  const selectedConversationRef = useRef(selectedConversation);
  selectedConversationRef.current = selectedConversation;

  const handleToggleProjectScope = useCallback(
    async (projectId: string, nextChecked: boolean) => {
      const activeConv = selectedConversationRef.current;
      if (!activeConv) return;
      const targetConvId = activeConv.id;

      // 1. If an operation on the SAME conversation is in-flight, ignore duplicate clicks
      // CRITICAL: DO NOT bump generation / operation counter on blocked duplicate clicks!
      if (activeScopeOpRef.current?.conversationId === targetConvId) {
        return;
      }

      // 2. Bind operation token + conversationId before awaiting.
      // Switching to a new conversation B immediately allows B to mutate even if A is pending.
      const opToken = ++scopeOpCounterRef.current;
      activeScopeOpRef.current = { conversationId: targetConvId, token: opToken };
      setScopeActionError(null);

      try {
        // Preserve all current scope IDs without filtering unresolved IDs
        const currentIds = activeConv.projectIds ?? [];
        let nextIds: string[];
        if (nextChecked) {
          if (currentIds.includes(projectId)) {
            if (activeScopeOpRef.current?.token === opToken) {
              activeScopeOpRef.current = null;
            }
            return;
          }
          nextIds = [...currentIds, projectId];
        } else {
          // Guard against removing scope during streaming
          if (chat.streaming) {
            if (activeScopeOpRef.current?.token === opToken) {
              activeScopeOpRef.current = null;
            }
            return;
          }
          nextIds = currentIds.filter((id) => id !== projectId);
        }

        const result = await conversations.setProjectIds(targetConvId, nextIds);

        // Check if completing operation still owns the lock and is still current
        const isStillOwner = activeScopeOpRef.current?.token === opToken;
        const isStillCurrentConv = selectedConversationRef.current?.id === targetConvId;

        if (!isMountedRef.current || !isStillOwner || !isStillCurrentConv) {
          // Stale completion (e.g. A finished after switching to B): safely inert!
          return;
        }

        // Handle conversations.setProjectIds returning null
        if (!result) {
          setScopeActionError('更新知识范围失败，未返回有效会话记录');
        }
      } catch (err) {
        const isStillOwner = activeScopeOpRef.current?.token === opToken;
        const isStillCurrentConv = selectedConversationRef.current?.id === targetConvId;
        if (isMountedRef.current && isStillOwner && isStillCurrentConv) {
          setScopeActionError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        // Release ONLY if the completing operation still owns the lock!
        if (activeScopeOpRef.current?.token === opToken) {
          activeScopeOpRef.current = null;
        }
      }
    },
    [chat.streaming, conversations],
  );

  // Conversation title rename state
  const [renamingConversation, setRenamingConversation] = useState(false);
  const [conversationTitleDraft, setConversationTitleDraft] = useState('');
  const [savingConversationTitle, setSavingConversationTitle] = useState(false);

  useEffect(() => {
    setRenamingConversation(false);
    setConversationTitleDraft('');
    setScopeActionError(null);
  }, [selectedConversation?.id]);

  const submitConversationRename = async () => {
    if (!selectedConversation || savingConversationTitle) return;
    setSavingConversationTitle(true);
    const ok = await handleRenameConversation(selectedConversation.id, conversationTitleDraft);
    setSavingConversationTitle(false);
    if (ok) setRenamingConversation(false);
  };

  const scopedProjectNames = useMemo(() => {
    const targetConv = activeChatConversation;
    if (targetConv?.projectIds && targetConv.projectIds.length > 0) {
      return targetConv.projectIds
        .map((pid) => projects.projects.find((p) => p.id === pid)?.name ?? (projects.projects.length ? null : pid))
        .filter((name): name is string => Boolean(name));
    }
    if (route.type === 'source' && selectedProject) {
      return [selectedProject.name];
    }
    return [];
  }, [activeChatConversation, projects.projects, route.type, selectedProject]);

  // Create single project-scoped durable conversation via atomic CREATE_CONVERSATION
  const handleCreateProjectConversation = async (project: Project) => {
    if (isCreatingConv) return;
    setIsCreatingConv(true);
    setCreateConvError(null);
    try {
      const title = `${project.name} 会话`;
      // Atomic request: video is deliberately omitted (no-video), projectIds is provided upfront
      const created = await send({
        type: 'CREATE_CONVERSATION',
        title,
        projectIds: [project.id],
      });
      if (!created || !created.id) {
        throw new Error('创建会话失败，未返回有效会话记录。');
      }
      let refreshedList: Conversation[] | null = null;
      try {
        refreshedList = await conversations.refresh();
      } catch {
        // Swallowed or caught refresh error
      }
      // Use the authoritative refresh result rather than waiting for React to
      // commit its state update before confirming the durable record exists.
      const isPopulated = Array.isArray(refreshedList) && refreshedList.some((c) => c.id === created.id);
      if (!isPopulated) {
        setCreateConvError('会话已创建，但在刷新会话列表时未获取到该会话，请手动刷新列表重试。');
        return;
      }
      conversations.select(created.id);
      navigate({ type: 'conversation', id: created.id });
    } catch (err) {
      setCreateConvError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCreatingConv(false);
    }
  };

  // A selection can only point at a record that is still in the durable list.
  // Deletion here, or a refresh that no longer contains the record, drops the
  // selection instead of leaving a detail pane bound to a removed id.
  // Gated on hasLoadedProjects / hasLoadedConversations from the hooks so that
  // in-flight initial requests or rejected reads never cause premature fallback.
  useEffect(() => {
    if (
      route.type === 'project' &&
      !projects.loading &&
      projects.hasLoadedProjects &&
      !projects.projects.some((p) => p.id === route.id)
    ) {
      navigate({ type: 'home' }, { replace: true });
    }
  }, [route, projects.loading, projects.hasLoadedProjects, projects.projects, navigate]);

  useEffect(() => {
    if (
      route.type === 'conversation' &&
      !conversations.loading &&
      conversations.hasLoadedConversations &&
      !conversations.conversations.some((c) => c.id === route.id)
    ) {
      navigate({ type: 'home' }, { replace: true });
    }
  }, [route, conversations.loading, conversations.hasLoadedConversations, conversations.conversations, navigate]);

  useEffect(() => {
    if (
      route.type === 'source' &&
      !projects.loading &&
      projects.hasLoadedProjects &&
      !projects.projects.some((p) => p.id === route.projectId)
    ) {
      navigate({ type: 'home' }, { replace: true });
    }
  }, [route, projects.loading, projects.hasLoadedProjects, projects.projects, navigate]);

  useEffect(() => {
    if (
      route.type === 'source' &&
      !loadingSources &&
      sourcesState?.projectId === route.projectId &&
      !sourcesError &&
      !currentSources.some((s) => s.id === route.sourceId)
    ) {
      navigate({ type: 'project', id: route.projectId }, { replace: true });
    }
  }, [route, loadingSources, sourcesState, sourcesError, currentSources, navigate]);

  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectFormError, setProjectFormError] = useState<string | null>(null);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [projectActionError, setProjectActionError] = useState<string | null>(null);
  const [conversationActionError, setConversationActionError] = useState<string | null>(null);

  useEffect(() => {
    setProjectActionError(null);
    setConversationActionError(null);
    setCreateConvError(null);
  }, [navSelection?.type, navSelection?.type === 'source' ? navSelection.sourceId : (navSelection ? navSelection.id : null)]);

  const handleCreateProject = async (name: string, description: string): Promise<boolean> => {
    if (isCreatingProject) return false;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setProjectFormError('项目名称不能为空');
      return false;
    }
    setIsCreatingProject(true);
    setProjectFormError(null);
    try {
      const created = await send({
        type: 'CREATE_PROJECT',
        name: trimmedName,
        description: description.trim() || undefined,
      });
      if (!created?.id) throw new Error('创建项目失败，未返回有效项目记录。');
      await projects.refresh();
      if (!isMountedRef.current) return true;
      setProjectFormOpen(false);
      closeSearch();
      navigate({ type: 'project', id: created.id });
      return true;
    } catch (err) {
      if (isMountedRef.current) setProjectFormError(errorText(err));
      return false;
    } finally {
      if (isMountedRef.current) setIsCreatingProject(false);
    }
  };

  const handleUpdateProject = async (
    projectId: string,
    name: string,
    description: string,
  ): Promise<boolean> => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setProjectActionError('项目名称不能为空');
      return false;
    }
    setProjectActionError(null);
    try {
      const updated = await send({
        type: 'UPDATE_PROJECT',
        projectId,
        name: trimmedName,
        description: description.trim(),
      });
      if (!updated) throw new Error('项目不存在或已被删除');
      await projects.refresh();
      return true;
    } catch (err) {
      if (isMountedRef.current) setProjectActionError(errorText(err));
      return false;
    }
  };

  const handleDeleteProject = async (projectId: string): Promise<void> => {
    setProjectActionError(null);
    try {
      assertOkReply(await send({ type: 'DELETE_PROJECT', projectId }), '删除项目失败');
    } catch (err) {
      if (isMountedRef.current) setProjectActionError(errorText(err));
      return;
    }
    if (!isMountedRef.current) return;
    // Only clear the selection if it still points at the deleted project; the
    // user may have navigated elsewhere while the delete was in flight.
    if (routeRef.current.type === 'project' && routeRef.current.id === projectId) {
      navigate({ type: 'home' }, { replace: true });
    }
    // Deleting a project also strips it from every conversation scope.
    await Promise.all([projects.refresh(), conversations.refresh()]);
    workspaceSearch.rerun();
  };

  const handleRemoveSource = async (projectId: string, sourceId: string): Promise<void> => {
    setProjectActionError(null);
    try {
      assertOkReply(
        await send({ type: 'REMOVE_SOURCE_FROM_PROJECT', projectId, sourceId }),
        '移除来源失败',
      );
    } catch (err) {
      if (isMountedRef.current) setProjectActionError(errorText(err));
      return;
    }
    if (!isMountedRef.current) return;
    if (selectedProjectIdRef.current === projectId) {
      // Drop the row immediately, then re-read the durable membership list.
      setSourcesState((prev) =>
        prev?.projectId === projectId
          ? { projectId, sources: prev.sources.filter((s) => s.id !== sourceId) }
          : prev,
      );
      setSelectedSource((prev) =>
        prev?.projectId === projectId && prev.sourceId === sourceId ? null : prev,
      );
      await Promise.all([loadProjectSources(projectId), knowledge.refresh()]);
    }
    workspaceSearch.rerun();
  };

  const handleRenameConversation = async (conversationId: string, title: string): Promise<boolean> => {
    if (!title.trim()) {
      setConversationActionError('会话名称不能为空');
      return false;
    }
    setConversationActionError(null);
    try {
      await conversations.rename(conversationId, title);
      return true;
    } catch (err) {
      if (isMountedRef.current) setConversationActionError(errorText(err));
      return false;
    }
  };

  const handleDeleteConversation = async (conversationId: string): Promise<void> => {
    setConversationActionError(null);
    try {
      await conversations.remove(conversationId);
    } catch (err) {
      if (isMountedRef.current) setConversationActionError(errorText(err));
      return;
    }
    if (!isMountedRef.current) return;
    if (routeRef.current.type === 'conversation' && routeRef.current.id === conversationId) {
      navigate({ type: 'home' }, { replace: true });
    }
    workspaceSearch.rerun();
  };

  const handleExportConversation = async (conversation: Conversation): Promise<void> => {
    setConversationActionError(null);
    try {
      const messages = await send({
        type: 'GET_CONVERSATION_MESSAGES',
        conversationId: conversation.id,
      });
      const markdown = exportConversationMarkdown(conversation, Array.isArray(messages) ? messages : []);
      const safeTitle = (conversation.title || '会话').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
      downloadFile(markdown, `${safeTitle}.md`, 'text/markdown;charset=utf-8');
    } catch (err) {
      if (isMountedRef.current) setConversationActionError(`导出失败：${errorText(err)}`);
    }
  };

  /* ------------------------------------------------ Workspace search navigation */

  const [searchDraft, setSearchDraft] = useState('');
  const [searchNavBusy, setSearchNavBusy] = useState(false);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [sourceChooser, setSourceChooser] = useState<SourceContextChooser | null>(null);
  const [pendingBrowse, setPendingBrowse] = useState<
    { projectId: string; sourceId: string; title: string; nonce: number } | null
  >(null);
  const searchNavTokenRef = useRef(0);

  const closeSearch = useCallback(() => {
    searchNavTokenRef.current += 1;
    workspaceSearch.clear();
    setSearchNotice(null);
    setSourceChooser(null);
    setSearchNavBusy(false);
  }, [workspaceSearch.clear]);

  /**
   * Starts a navigation from a search result. Results are a snapshot, so every
   * navigation re-reads the target from the worker first. The returned check
   * turns false once another navigation, search, or close supersedes it.
   */
  const beginSearchNavigation = () => {
    const token = ++searchNavTokenRef.current;
    const generation = workspaceSearch.currentGeneration();
    setSearchNavBusy(true);
    setSearchNotice(null);
    return () =>
      isMountedRef.current &&
      token === searchNavTokenRef.current &&
      generation === workspaceSearch.currentGeneration();
  };

  const reportStaleResult = (message: string) => {
    setSearchNotice(message);
    setSourceChooser(null);
    setSearchNavBusy(false);
    workspaceSearch.rerun();
  };

  const navigateToSourceInProject = async (projectId: string, sourceId: string, title: string, isCurrent: () => boolean) => {
    if (!projects.projects.some((p) => p.id === projectId)) await projects.refresh();
    if (!isCurrent()) return;
    closeSearch();
    setUserFocusedProjectId(projectId);
    setSelectedSource({ projectId, sourceId });
    navigate({ type: 'project', id: projectId });
  };

  const openSearchProject = async (projectId: string) => {
    const isCurrent = beginSearchNavigation();
    try {
      const project = await send({ type: 'GET_PROJECT', projectId });
      if (!isCurrent()) return;
      if (!project) {
        reportStaleResult('该项目已不存在，搜索结果已刷新。');
        return;
      }
      if (!projects.projects.some((p) => p.id === projectId)) await projects.refresh();
      if (!isCurrent()) return;
      closeSearch();
      navigate({ type: 'project', id: projectId });
    } catch (err) {
      if (isCurrent()) {
        setSearchNotice(errorText(err));
        setSearchNavBusy(false);
      }
    }
  };

  const openSearchConversation = async (conversationId: string) => {
    const isCurrent = beginSearchNavigation();
    try {
      const conversation = await send({ type: 'GET_CONVERSATION', conversationId });
      if (!isCurrent()) return;
      if (!conversation) {
        reportStaleResult('该会话已被删除，搜索结果已刷新。');
        return;
      }
      if (!conversations.conversations.some((c) => c.id === conversationId)) await conversations.refresh();
      if (!isCurrent()) return;
      closeSearch();
      conversations.select(conversationId);
      navigate({ type: 'conversation', id: conversationId });
    } catch (err) {
      if (isCurrent()) {
        setSearchNotice(errorText(err));
        setSearchNavBusy(false);
      }
    }
  };

  /** A Source only opens inside a Project it currently belongs to, chosen explicitly when shared. */
  const openSearchSource = async (source: { id: string; title: string }) => {
    const isCurrent = beginSearchNavigation();
    setSourceChooser(null);
    try {
      const owners = await send({ type: 'GET_SOURCE_PROJECTS', sourceId: source.id });
      if (!isCurrent()) return;
      const live = Array.isArray(owners) ? owners : [];
      if (live.length === 0) {
        reportStaleResult('该来源已不属于任何项目，搜索结果已刷新。');
        return;
      }
      if (live.length === 1) {
        await navigateToSourceInProject(live[0]!.id, source.id, source.title, isCurrent);
        return;
      }
      setSourceChooser({
        sourceId: source.id,
        title: source.title,
        projects: live.map((p) => ({ id: p.id, name: p.name })),
      });
      setSearchNavBusy(false);
    } catch (err) {
      if (isCurrent()) {
        setSearchNotice(errorText(err));
        setSearchNavBusy(false);
      }
    }
  };

  const chooseSourceProject = async (projectId: string) => {
    const chooser = sourceChooser;
    if (!chooser) return;
    const isCurrent = beginSearchNavigation();
    try {
      const owners = await send({ type: 'GET_SOURCE_PROJECTS', sourceId: chooser.sourceId });
      if (!isCurrent()) return;
      if (!Array.isArray(owners) || !owners.some((p) => p.id === projectId)) {
        reportStaleResult('该来源已不在所选项目中，搜索结果已刷新。');
        return;
      }
      await navigateToSourceInProject(projectId, chooser.sourceId, chooser.title, isCurrent);
    } catch (err) {
      if (isCurrent()) {
        setSearchNotice(errorText(err));
        setSearchNavBusy(false);
      }
    }
  };

  /**
   * Opens a Knowledge hit at its timestamp. The chunk is re-read through a
   * Project the Source still belongs to, and the freshly built trusted
   * reference is what gets opened.
   */
  const openSearchKnowledge = async (hit: WorkspaceSearchKnowledgeHit) => {
    const isCurrent = beginSearchNavigation();
    try {
      const owners = await send({ type: 'GET_SOURCE_PROJECTS', sourceId: hit.sourceId });
      if (!isCurrent()) return;
      const owner = Array.isArray(owners) ? owners[0] : undefined;
      if (!owner) {
        reportStaleResult('该知识所属来源已不在任何项目中，搜索结果已刷新。');
        return;
      }
      const reply = await send({ type: 'GET_SOURCE_KNOWLEDGE_CHUNKS', projectId: owner.id, sourceId: hit.sourceId });
      if (!isCurrent()) return;
      const fresh = reply?.ok === true ? reply.chunks.find((chunk) => chunk.chunkId === hit.chunkId) : undefined;
      if (!fresh) {
        reportStaleResult('该知识片段已不可用，搜索结果已刷新。');
        return;
      }
      setSearchNavBusy(false);
      handleReferenceTimeAction(fresh.reference);
    } catch (err) {
      if (isCurrent()) {
        setSearchNotice(errorText(err));
        setSearchNavBusy(false);
      }
    }
  };

  const searchActive = workspaceSearch.state.status !== 'idle';

  return (
    <div className="flex h-screen flex-col bg-white text-neutral-900 antialiased dark:bg-neutral-900 dark:text-neutral-100">
      {/* Workspace Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-neutral-200/80 px-4 md:px-6 dark:border-neutral-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white shadow-sm">
            <LayersIcon className="h-4 w-4" />
          </div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
              vSub 工作区
            </h1>
            <span className="hidden text-xs text-neutral-400 sm:inline dark:text-neutral-500">
              项目与会话管理
            </span>
          </div>
        </div>

        <form
          data-testid="workspace-search-form"
          role="search"
          className="mx-4 flex min-w-0 max-w-md flex-1 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            searchNavTokenRef.current += 1;
            setSearchNotice(null);
            setSourceChooser(null);
            setSearchNavBusy(false);
            void workspaceSearch.run(searchDraft);
          }}
        >
          <input
            type="search"
            id="workspace-search-input"
            name="workspace-search"
            data-testid="workspace-search-input"
            aria-label="搜索工作区"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="搜索项目、来源、会话和知识…"
            className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          />
          <button
            type="submit"
            data-testid="workspace-search-submit"
            disabled={!searchDraft.trim()}
            className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            搜索
          </button>
        </form>

        <div className="flex items-center gap-2">
          <ThemeToggle theme={theme} onChange={setTheme} />
          {typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage && (
            <button
              type="button"
              onClick={() => void chrome.runtime.openOptionsPage()}
              className="rounded-lg border border-neutral-200 px-2.5 py-1 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              设置
            </button>
          )}
        </div>
      </header>

      {/* Three-Column Desktop Shell (Phase 2 Persistent Shell) */}
      <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
        {/* Left Navigation Sidebar */}
        {isNavCollapsed ? (
          <aside
            className="flex w-12 min-w-12 shrink-0 flex-col items-center border-r border-neutral-200/80 bg-neutral-50/50 py-3 dark:border-neutral-800 dark:bg-neutral-900/60"
            data-testid="nav-rail-collapsed"
            data-collapsed="true"
          >
            <button
              type="button"
              data-testid="toggle-nav-btn"
              aria-label="展开导航栏"
              title="展开导航栏"
              onClick={() => setUserNavOverride('expanded')}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
            >
              <ChevronRightIcon className="h-4 w-4" />
            </button>
            <div className="mt-4 flex flex-col items-center space-y-3 w-full">
              <button
                type="button"
                data-testid="nav-collapsed-projects-btn"
                onClick={() => {
                  if (projects.projects[0]) {
                    closeSearch();
                    navigate({ type: 'project', id: projects.projects[0].id });
                  } else {
                    setUserNavOverride('expanded');
                  }
                }}
                className="relative flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
                title={`项目列表 (${projects.projects.length})`}
                aria-label={`项目列表 (${projects.projects.length})`}
              >
                <FolderIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-neutral-200 px-1 text-[9px] font-bold text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
                  {projects.projects.length}
                </span>
              </button>
              <button
                type="button"
                data-testid="nav-collapsed-conversations-btn"
                onClick={() => {
                  if (rootConversations[0]) {
                    closeSearch();
                    conversations.select(rootConversations[0].id);
                    navigate({ type: 'conversation', id: rootConversations[0].id });
                  } else {
                    setUserNavOverride('expanded');
                  }
                }}
                className="relative flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
                title={`全部会话 (${rootConversations.length})`}
                aria-label={`全部会话 (${rootConversations.length})`}
              >
                <MessageSquareIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-neutral-200 px-1 text-[9px] font-bold text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
                  {rootConversations.length}
                </span>
              </button>
            </div>
          </aside>
        ) : (
          <aside className="flex w-[240px] min-w-[240px] shrink-0 flex-col border-r border-neutral-200/80 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/60">
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3 space-y-5">
              {/* Projects List Section */}
              <section data-testid="nav-projects-section">
                <div className="mb-2 flex items-center justify-between px-2 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-neutral-700 dark:text-neutral-300">
                    <FolderIcon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>知识库项目</span>
                    <span className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                      {projects.projects.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      data-testid="toggle-nav-btn"
                      aria-label="折叠导航栏"
                      title="折叠导航栏"
                      onClick={() => setUserNavOverride('collapsed')}
                      className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                    >
                      <ChevronLeftIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="open-create-project-btn"
                      onClick={() => {
                        setProjectFormError(null);
                        setProjectFormOpen((open) => !open);
                      }}
                      className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                      title="新建项目"
                      aria-label="新建项目"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void projects.refresh()}
                      disabled={projects.loading}
                      className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                      title="刷新项目列表"
                      aria-label="刷新项目列表"
                    >
                      <RefreshIcon
                        className={`h-3.5 w-3.5 ${projects.loading ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>
                </div>

                {projectFormOpen && (
                  <ProjectForm
                    testId="create-project-form"
                    submitLabel="创建项目"
                    pending={isCreatingProject}
                    error={projectFormError}
                    onSubmit={handleCreateProject}
                    onCancel={() => {
                      setProjectFormOpen(false);
                      setProjectFormError(null);
                    }}
                  />
                )}

                {projects.error && (
                  <div
                    role="alert"
                    className="mb-2 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                  >
                    <p className="font-medium">加载项目失败</p>
                    <p className="mt-0.5 text-[11px] break-words">{projects.error}</p>
                  </div>
                )}

                {projects.loading && projects.projects.length === 0 ? (
                  <div className="py-4 text-center text-xs text-neutral-400 dark:text-neutral-500">
                    正在加载项目…
                  </div>
                ) : projects.projects.length === 0 ? (
                  <div
                    data-testid="projects-empty-state"
                    className="rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500"
                  >
                    <p>暂无知识库项目</p>
                    {!projectFormOpen && (
                      <button
                        type="button"
                        data-testid="empty-create-project-btn"
                        onClick={() => {
                          setProjectFormError(null);
                          setProjectFormOpen(true);
                        }}
                        className="mt-2 inline-flex items-center gap-1 rounded-md bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <PlusIcon className="h-3 w-3" />
                        <span>新建项目</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {projects.projects.map((project) => {
                      const isSelected =
                        (navSelection?.type === 'project' && navSelection.id === project.id) ||
                        (route.type === 'source' && route.projectId === project.id);
                      const isExpanded = expandedProjects[project.id] ?? true;
                      const projectConvs = conversations.conversations
                        .filter(
                          (c) =>
                            Array.isArray(c.projectIds) && c.projectIds.includes(project.id),
                        )
                        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

                      return (
                        <TreeNode
                          key={project.id}
                          level="parent"
                          label={project.name}
                          description={project.description}
                          count={projectConvs.length}
                          expanded={isExpanded}
                          selected={isSelected}
                          icon={<FolderIcon className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />}
                          testId={`project-nav-item-${project.id}`}
                          childrenTestId="nav-conversations-section"
                          toggleTestId={`project-nav-toggle-${project.id}`}
                          onToggle={() => toggleProjectExpand(project.id)}
                          onClick={() => {
                            closeSearch();
                            navigate({ type: 'project', id: project.id });
                          }}
                        >
                          {projectConvs.map((conv) => {
                            const isConvActive =
                              route.type === 'conversation' && route.id === conv.id;
                            return (
                              <TreeNode
                                key={`${project.id}-${conv.id}`}
                                level="child"
                                label={conv.title || '未命名会话'}
                                selected={isConvActive}
                                icon={
                                  <MessageSquareIcon
                                    className={`h-3 w-3 shrink-0 ${
                                      isConvActive ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400'
                                    }`}
                                  />
                                }
                                testId={`conversation-nav-item-${conv.id}`}
                                data-project-id={project.id}
                                data-project-conversation-id={`${project.id}-${conv.id}`}
                                onClick={() => {
                                  closeSearch();
                                  conversations.select(conv.id);
                                  navigate({ type: 'conversation', id: conv.id });
                                }}
                              />
                            );
                          })}
                          <button
                            type="button"
                            data-testid={`project-new-conversation-${project.id}`}
                            onClick={() => void handleCreateProjectConversation(project)}
                            className="group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-normal text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 transition-colors"
                          >
                            <PlusIcon className="h-3 w-3 shrink-0" />
                            <span>＋ 新会话</span>
                          </button>
                        </TreeNode>
                      );
                    })}

                    {unassociatedConvs.length > 0 && (
                      <TreeNode
                        key="unassociated-projects"
                        level="parent"
                        label="未分类"
                        count={unassociatedConvs.length}
                        // Intentionally defaults to expanded as a fallback bucket so unassociated conversations remain immediately discoverable
                        expanded={expandedProjects['__unassociated'] ?? true}
                        icon={<FolderIcon className="h-4 w-4 text-neutral-400 dark:text-neutral-500 shrink-0" />}
                        childrenTestId="nav-conversations-section"
                        toggleTestId="project-nav-toggle-unassociated"
                        onToggle={() => toggleProjectExpand('__unassociated')}
                      >
                        {unassociatedConvs.map((conv) => {
                          const isConvActive =
                            route.type === 'conversation' && route.id === conv.id;
                          return (
                            <TreeNode
                              key={`unassociated-${conv.id}`}
                              level="child"
                              label={conv.title || '未命名会话'}
                              selected={isConvActive}
                              icon={
                                <MessageSquareIcon
                                  className={`h-3 w-3 shrink-0 ${
                                    isConvActive ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400'
                                  }`}
                                />
                              }
                              testId={`conversation-nav-item-${conv.id}`}
                              onClick={() => {
                                closeSearch();
                                conversations.select(conv.id);
                                navigate({ type: 'conversation', id: conv.id });
                              }}
                            />
                          );
                        })}
                      </TreeNode>
                    )}

                    <button
                      type="button"
                      data-testid="nav-create-project-row"
                      onClick={() => {
                        setProjectFormError(null);
                        setProjectFormOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-neutral-500 hover:bg-neutral-200/50 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800/60 dark:hover:text-neutral-200 transition-all"
                    >
                      <PlusIcon className="h-3.5 w-3.5 shrink-0" />
                      <span>＋ 新建项目</span>
                    </button>
                  </div>
                )}
              </section>

              {/* Recent CollapsibleSection */}
              <CollapsibleSection
                title="最近"
                open={recentOpen}
                onToggle={toggleRecentOpen}
                testId="nav-recent-section"
                toggleTestId="nav-recent-toggle"
                action={
                  <button
                    type="button"
                    onClick={() => void conversations.refresh()}
                    disabled={conversations.loading}
                    className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                    title="刷新会话列表"
                    aria-label="刷新会话列表"
                  >
                    <RefreshIcon
                      className={`h-3.5 w-3.5 ${conversations.loading ? 'animate-spin' : ''}`}
                    />
                  </button>
                }
              >
                {recentConversations.length === 0 ? (
                  <div className="p-2 text-center text-xs text-neutral-400 dark:text-neutral-500">
                    暂无最近会话
                  </div>
                ) : (
                  recentConversations.map((conv) => {
                    const isConvActive =
                      route.type === 'conversation' && route.id === conv.id;
                    return (
                      <TreeNode
                        key={`recent-${conv.id}`}
                        level="child"
                        label={conv.title || '未命名会话'}
                        selected={isConvActive}
                        icon={
                          <MessageSquareIcon
                            className={`h-3 w-3 shrink-0 ${
                              isConvActive ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400'
                            }`}
                          />
                        }
                        testId={`nav-recent-conversation-${conv.id}`}
                        onClick={() => {
                          closeSearch();
                          conversations.select(conv.id);
                          navigate({ type: 'conversation', id: conv.id });
                        }}
                      />
                    );
                  })
                )}
              </CollapsibleSection>
            </div>
          </aside>
        )}

        {/* Middle Main Workspace (Center) */}
        <main
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-neutral-900"
          data-testid="workspace-detail-pane"
        >
          {searchActive ? (
            <WorkspaceSearchResults
              state={workspaceSearch.state}
              busy={searchNavBusy}
              notice={searchNotice}
              chooser={sourceChooser}
              onClose={closeSearch}
              onOpenProject={(id) => void openSearchProject(id)}
              onOpenConversation={(id) => void openSearchConversation(id)}
              onOpenSource={(source) => void openSearchSource(source)}
              onOpenKnowledge={(hit) => void openSearchKnowledge(hit)}
              onChooseSourceProject={(id) => void chooseSourceProject(id)}
              onCancelChooser={() => setSourceChooser(null)}
            />
          ) : route.type === 'home' ? (
            <Home
              projects={projects.projects}
              conversations={conversations.conversations}
              onNavigate={navigate}
              onCreateProject={() => {
                setProjectFormError(null);
                setProjectFormOpen(true);
              }}
              onRefresh={() => {
                void projects.refresh();
                void conversations.refresh();
              }}
              focusedProjectId={effectiveProjectId}
              currentKnowledge={knowledge}
            />
          ) : route.type === 'source' ? (
            /* Reading Mode Split Pane (F2) */
            <div className="flex flex-1 min-h-0 flex-row overflow-hidden" data-testid="reading-mode-root">
              {/* Left Reading Area */}
              <div
                className="flex flex-1 min-h-0 flex-col border-r border-neutral-200/80 overflow-hidden dark:border-neutral-800"
                data-testid="reading-area"
              >
                {/* Header & Tabs */}
                <div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-200/80 px-4 dark:border-neutral-800">
                  <div className="flex items-center gap-1 bg-neutral-100 p-0.5 rounded-lg dark:bg-neutral-800" role="tablist" data-testid="reading-tabs">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeReadingTab === 'transcript'}
                      data-testid="reading-tab-transcript"
                      onClick={() => setActiveReadingTab('transcript')}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${
                        activeReadingTab === 'transcript'
                          ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-700 dark:text-neutral-100'
                          : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                      }`}
                    >
                      逐字稿
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeReadingTab === 'knowledge'}
                      data-testid="reading-tab-knowledge"
                      onClick={() => setActiveReadingTab('knowledge')}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${
                        activeReadingTab === 'knowledge'
                          ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-700 dark:text-neutral-100'
                          : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                      }`}
                    >
                      知识切片
                    </button>
                  </div>
                  {readingSource && (
                    <div className="flex items-center gap-1.5 text-xs text-neutral-500 max-w-[240px]">
                      <VideoIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate" title={readingSource.title || readingSource.url}>
                        {readingSource.title || '未知来源'}
                      </span>
                      {readingSource.url && (
                        <a
                          href={readingSource.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`reading-open-source-${readingSource.id}`}
                          className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                          title="在原网站打开"
                        >
                          <ExternalLinkIcon className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  )}
                </div>

                {/* Tab Panels: Exactly one independent overflow-y-auto scroll owner */}
                {activeReadingTab === 'transcript' ? (
                  <div
                    data-testid="reading-transcript-panel"
                    className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3"
                  >
                    <div data-testid="reading-panel-transcript" className="space-y-3">
                      {loadingSources || transcriptLoading ? (
                        <div data-testid="reading-transcript-loading" className="flex items-center justify-center gap-2 py-12 text-xs text-neutral-500">
                          <RefreshIcon className="h-4 w-4 animate-spin" />
                          <span>正在加载逐字稿…</span>
                        </div>
                      ) : transcriptError ? (
                        <div
                          role="alert"
                          data-testid="reading-transcript-error"
                          className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                        >
                          <p className="font-medium">加载逐字稿失败</p>
                          <p className="mt-1 break-words">{transcriptError}</p>
                        </div>
                      ) : !readingSource?.video ? (
                        <div
                          data-testid="reading-transcript-empty"
                          className="rounded-lg border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500"
                        >
                          该来源未关联视频信息，暂无逐字稿。
                        </div>
                      ) : !transcript || transcript.cues.length === 0 ? (
                        <div
                          data-testid="reading-transcript-empty"
                          className="rounded-lg border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500"
                        >
                          暂无逐字稿内容。可在侧边栏获取字幕或建立语音识别。
                        </div>
                      ) : (
                        <div data-testid="reading-transcript-content" className="space-y-2">
                          <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800 text-[11px] text-neutral-400">
                            <span>共 {transcript.cues.length} 条字幕</span>
                            <span>语言: {transcript.lang || '原始'}</span>
                          </div>
                          <div data-testid="reading-transcript-cues" className="space-y-1.5">
                            {transcript.cues.map((cue, idx) => (
                              <div
                                key={cue.idx ?? idx}
                                data-testid={`reading-transcript-cue-${cue.idx ?? idx}`}
                                className="flex items-start gap-3 rounded-md p-2 hover:bg-neutral-50 dark:hover:bg-neutral-850 transition-colors"
                              >
                                <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400 shrink-0 select-none pt-0.5">
                                  {formatTimestamp(cue.fromMs)}
                                </span>
                                <p className="text-xs leading-relaxed text-neutral-800 dark:text-neutral-200 break-words flex-1">
                                  {cue.content}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="reading-knowledge-panel"
                    className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3"
                  >
                    <div data-testid="reading-panel-knowledge">
                      <ProjectKnowledgeExplorer explorer={explorer} embedded={true} />
                    </div>
                  </div>
                )}
              </div>

              {/* Right Chat Pane */}
              <div className="flex flex-1 min-h-0 flex-col overflow-hidden p-4 md:p-6 space-y-4" data-testid="reading-chat-pane">
                {/* Context Pills Bar */}
                <div className="flex flex-wrap items-center gap-1.5" data-testid="conversation-context-pills">
                  <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
                    知识范围
                  </span>
                  {scopedProjectNames.length > 0 ? (
                    <>
                      {scopedProjectNames.map((name, idx) => (
                        <ContextPill
                          key={idx}
                          label={name}
                          tone="primary"
                          icon={<FolderIcon className="h-3 w-3" />}
                        />
                      ))}
                      <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                        整个项目的来源都在检索范围内
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-amber-600 dark:text-amber-400">
                      未关联知识项目（对话已停用）
                    </span>
                  )}
                </div>

                {/* Chat Area */}
                {activeChatConversation ? (
                  <div className="flex flex-1 min-h-0 flex-col">
                    <WorkspaceConversationChat conversation={activeChatConversation} chat={chat} />
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center p-6 text-center space-y-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-purple-50 text-purple-600 dark:bg-purple-950/60 dark:text-purple-400">
                      <MessageSquareIcon className="h-6 w-6" />
                    </div>
                    <p className="text-xs text-neutral-500">该项目暂无关联会话，可在此新建会话进行提问</p>
                    {selectedProject && (
                      <button
                        type="button"
                        data-testid="reading-start-chat-btn"
                        disabled={isCreatingConv}
                        onClick={() => void handleCreateProjectConversation(selectedProject)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
                      >
                        <PlusIcon className="h-3.5 w-3.5" />
                        <span>{isCreatingConv ? '正在创建…' : '开始对话'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : selectedProject ? (
            /* Project Overview State (Phase 2 §2.3) */
            <div
              className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden"
              data-testid="project-detail"
            >
              <div
                className="flex flex-1 min-h-0 flex-col overflow-hidden p-6 md:p-8 space-y-6"
                data-testid="project-overview-root"
              >
                {/* Header with Project Title, Description, and Actions */}
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                        <FolderIcon className="h-5 w-5" />
                      </span>
                      <h2 className="truncate text-xl font-bold text-neutral-900 dark:text-neutral-100">
                        {selectedProject.name}
                      </h2>
                    </div>
                    <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {selectedProject.description || '暂无项目描述'}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <ProjectKnowledgeSummaryLine
                        summary={knowledge.state?.summary ?? null}
                        error={knowledge.error ?? null}
                      />
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      data-testid="create-project-conversation-btn"
                      disabled={isCreatingConv}
                      onClick={() => void handleCreateProjectConversation(selectedProject)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60 transition-colors"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      <span>{isCreatingConv ? '创建中…' : '新会话'}</span>
                    </button>
                  </div>
                </div>

                {projectActionError && (
                  <div
                    role="alert"
                    data-testid="project-action-error"
                    className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                  >
                    <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                    <span>{projectActionError}</span>
                  </div>
                )}
                {createConvError && (
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                    {createConvError}
                  </p>
                )}

                {/* Section 1: 来源概况 (Three Stats Cards) */}
                <div>
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    来源概况
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {/* Card 1: Sources */}
                    <div
                      data-testid="project-overview-stat-sources"
                      className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-4 shadow-xs dark:border-neutral-800 dark:bg-neutral-850/60"
                    >
                      <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">来源总数</span>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{overviewTotalSources}</span>
                        <span className="text-xs text-neutral-500">个来源</span>
                      </div>
                    </div>

                    {/* Card 2: Indexed & searchable */}
                    <div
                      data-testid="project-overview-stat-indexed"
                      className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-4 shadow-xs dark:border-neutral-800 dark:bg-neutral-850/60"
                    >
                      <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">知识索引</span>
                      <div className="mt-2 flex items-baseline gap-1.5">
                        <span className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{overviewIndexedSources}</span>
                        <span className="text-xs text-neutral-500">已索引，可检索</span>
                      </div>
                    </div>

                    {/* Card 3: Pending or All Ready */}
                    <div
                      data-testid="project-overview-stat-pending"
                      className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-4 shadow-xs dark:border-neutral-800 dark:bg-neutral-850/60"
                    >
                      <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">就绪状态</span>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        {overviewPendingCount > 0 ? (
                          <>
                            <div className="min-w-0 flex-1">
                              <span className="text-sm font-bold text-amber-600 dark:text-amber-400">
                                {overviewPendingCount} 未就绪
                              </span>
                              {firstPendingSource && (
                                <div className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                                  · {firstPendingSource.title}
                                </div>
                              )}
                            </div>
                            {firstPendingSource && (
                              <button
                                type="button"
                                data-testid={`project-overview-retry-${firstPendingSource.id}`}
                                onClick={() => void knowledge.retry(firstPendingSource.id)}
                                className="shrink-0 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60 transition-colors"
                              >
                                重试
                              </button>
                            )}
                          </>
                        ) : (
                          <span className="text-sm font-semibold text-neutral-600 dark:text-neutral-400">
                            全部就绪
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section 2: 最近对话 (Top 5 conversations) */}
                <div>
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    最近对话
                  </h3>
                  {recentProjectConvs.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-neutral-200 p-6 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
                      该项目暂无对话，在下方输入框开始第一段对话
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {recentProjectConvs.map((conv) => (
                        <button
                          key={conv.id}
                          type="button"
                          data-testid={`project-overview-recent-${conv.id}`}
                          onClick={() => {
                            closeSearch();
                            conversations.select(conv.id);
                            navigate({ type: 'conversation', id: conv.id });
                          }}
                          className="flex w-full items-start justify-between gap-3 rounded-xl border border-neutral-200/80 bg-white p-3 text-left shadow-xs transition hover:border-neutral-300 hover:bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-850/60 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                              {conv.title || '未命名会话'}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                              {overviewSummaries[conv.id] || '无消息记录'}
                            </div>
                          </div>
                          <span className="shrink-0 text-[10px] text-neutral-400 dark:text-neutral-500">
                            {formatDate(conv.updatedAt)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Section 3: 底部输入框 (Composer) */}
                <div className="pt-2">
                  <div className="rounded-xl border border-neutral-200 bg-white p-3 shadow-xs transition focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/20 dark:border-neutral-800 dark:bg-neutral-900 dark:focus-within:border-blue-400">
                    <textarea
                      data-testid="project-overview-composer"
                      className="w-full resize-none bg-transparent text-xs leading-relaxed text-neutral-900 placeholder:text-neutral-400 outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:text-neutral-100 dark:placeholder:text-neutral-500"
                      rows={2}
                      value={overviewDraft}
                      disabled={isCreatingOverviewConv}
                      placeholder="问点什么，开始一段新会话…"
                      onChange={(e) => setOverviewDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleOverviewComposerSend();
                        }
                      }}
                    />
                    <div className="flex items-center justify-between pt-2">
                      <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                        Enter 发送 · Shift+Enter 换行
                      </span>
                      <button
                        type="button"
                        data-testid="project-overview-send-btn"
                        disabled={!overviewDraft.trim() || isCreatingOverviewConv}
                        onClick={() => void handleOverviewComposerSend()}
                        className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
                      >
                        <span>{isCreatingOverviewConv ? '创建中…' : '发送'}</span>
                      </button>
                    </div>
                  </div>
                  {overviewComposerError && (
                    <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {overviewComposerError}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : selectedConversation ? (
            /* Conversation Chat View (IA §5.2 rule 1, 6) */
            <div
              className="flex flex-1 min-h-0 flex-col overflow-hidden p-6 md:p-8 space-y-4"
              data-testid="conversation-detail"
            >
              {/* Header */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="rounded-md bg-purple-100 p-1.5 text-purple-600 dark:bg-purple-950/60 dark:text-purple-400">
                    <MessageSquareIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    {renamingConversation ? (
                      <form
                        data-testid="rename-conversation-form"
                        className="flex items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void submitConversationRename();
                        }}
                      >
                        <input
                          type="text"
                          id="rename-conversation-input"
                          name="conversation-title"
                          data-testid="rename-conversation-input"
                          value={conversationTitleDraft}
                          disabled={savingConversationTitle}
                          onChange={(e) => setConversationTitleDraft(e.target.value)}
                          className="min-w-0 flex-1 rounded-md border border-blue-400 bg-white px-2 py-1 text-sm text-neutral-900 outline-none dark:bg-neutral-800 dark:text-neutral-100"
                        />
                        <button
                          type="submit"
                          data-testid="rename-conversation-submit"
                          disabled={savingConversationTitle || !conversationTitleDraft.trim()}
                          className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          disabled={savingConversationTitle}
                          onClick={() => setRenamingConversation(false)}
                          className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-200/60 dark:hover:bg-neutral-700/60"
                        >
                          取消
                        </button>
                      </form>
                    ) : (
                      <h2 className="truncate text-lg font-bold text-neutral-900 dark:text-neutral-100">
                        {selectedConversation.title || '未命名会话'}
                      </h2>
                    )}
                  </div>
                </div>

                {/* Title Actions */}
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    data-testid="rename-conversation-btn"
                    onClick={() => {
                      setConversationTitleDraft(selectedConversation.title);
                      setRenamingConversation(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  >
                    <EditIcon className="h-3.5 w-3.5" />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    data-testid="export-conversation-btn"
                    onClick={() => void handleExportConversation(selectedConversation)}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    <span>导出 Markdown</span>
                  </button>
                  <ConfirmAction
                    testId="delete-conversation-btn"
                    label="删除"
                    icon={<TrashIcon className="h-3.5 w-3.5" />}
                    message={`删除会话「${selectedConversation.title || '未命名会话'}」及其全部消息？`}
                    onConfirm={() => handleDeleteConversation(selectedConversation.id)}
                  />
                </div>
              </div>

              {conversationActionError && (
                <div
                  role="alert"
                  data-testid="conversation-action-error"
                  className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                >
                  <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                  <span>{conversationActionError}</span>
                </div>
              )}

              {/* Context Pills Bar */}
              <div className="flex flex-wrap items-center gap-1.5" data-testid="conversation-context-pills">
                <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
                  知识范围
                </span>
                {scopedProjectNames.length > 0 ? (
                  <>
                    {scopedProjectNames.map((name, idx) => (
                      <ContextPill
                        key={idx}
                        label={name}
                        tone="primary"
                        icon={<FolderIcon className="h-3 w-3" />}
                      />
                    ))}
                    <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                      整个项目的来源都在检索范围内
                    </span>
                  </>
                ) : (
                  <span className="text-xs text-amber-600 dark:text-amber-400">
                    未关联知识项目（对话已停用）
                  </span>
                )}
              </div>

              {/* Chat Area - flex-1 min-h-0 */}
              <div className="flex flex-1 min-h-0 flex-col">
                <WorkspaceConversationChat conversation={selectedConversation} chat={chat} />
              </div>
            </div>
          ) : (
            <EmptyDetailPlaceholder
              hasProjects={projects.projects.length > 0}
              onCreateProject={() => {
                setProjectFormError(null);
                setProjectFormOpen(true);
              }}
            />
          )}
        </main>

        {/* Right Column (ContextRail) */}
        <ContextRail
          projects={projects.projects}
          loadingProjects={projects.loading}
          selectedConversation={activeChatConversation}
          focusedProjectId={effectiveProjectId}
          onSelectFocusedProject={(id) => setUserFocusedProjectId(id)}
          sources={currentSources}
          loadingSources={loadingSources}
          sourcesError={sourcesError}
          onRefreshSources={() => {
            if (effectiveProjectId) {
              void loadProjectSources(effectiveProjectId);
              void knowledge.refresh();
              void importJob.refresh();
            }
          }}
          knowledge={knowledge}
          importJob={importJob}
          isStreaming={chat.streaming}
          onToggleProjectScope={handleToggleProjectScope}
          scopeActionError={scopeActionError}
          onUpdateProject={handleUpdateProject}
          onDeleteProject={handleDeleteProject}
          onRemoveSource={(sourceId) => {
            if (effectiveProjectId) {
              return handleRemoveSource(effectiveProjectId, sourceId);
            }
          }}
          selectedSourceId={activeSelectedSourceId}
          onSelectSource={(sourceId) => {
            if (effectiveProjectId) {
              setSelectedSource({ projectId: effectiveProjectId, sourceId });
              navigate({ type: 'source', projectId: effectiveProjectId, sourceId });
            }
          }}
          onCreateProject={() => {
            setProjectFormError(null);
            setProjectFormOpen(true);
          }}
          projectActionError={projectActionError}
          collapsed={isRightRailCollapsed}
          onToggleCollapse={handleToggleRightRail}
        />
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- Project Detail */

function ProjectForm({
  testId,
  submitLabel,
  initialName = '',
  initialDescription = '',
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  testId: string;
  submitLabel: string;
  initialName?: string;
  initialDescription?: string;
  pending: boolean;
  error: string | null;
  onSubmit: (name: string, description: string) => Promise<boolean> | void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const inputClass =
    'w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100';

  return (
    <form
      data-testid={testId}
      className="mb-2 space-y-2 rounded-lg border border-neutral-200 bg-white p-2.5 dark:border-neutral-800 dark:bg-neutral-900"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        void onSubmit(name, description);
      }}
    >
      <input
        type="text"
        id={`${testId}-name`}
        name="project-name"
        data-testid={`${testId}-name`}
        placeholder="项目名称"
        value={name}
        disabled={pending}
        onChange={(e) => setName(e.target.value)}
        className={inputClass}
      />
      <input
        type="text"
        id={`${testId}-description`}
        name="project-description"
        data-testid={`${testId}-description`}
        placeholder="项目描述（选填）"
        value={description}
        disabled={pending}
        onChange={(e) => setDescription(e.target.value)}
        className={inputClass}
      />
      {error && (
        <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={pending}
          className="rounded px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-700/60"
        >
          取消
        </button>
        <button
          type="submit"
          data-testid={`${testId}-submit`}
          disabled={pending || !name.trim()}
          className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? '保存中…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

/* ----------------------------------------------------------------- Empty Placeholder */

function EmptyDetailPlaceholder({
  hasProjects,
  onCreateProject,
}: {
  hasProjects: boolean;
  onCreateProject: () => void;
}) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center p-8 text-center"
      data-testid="empty-detail-placeholder"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-400 dark:bg-neutral-800 dark:text-neutral-500">
        <LayersIcon className="h-8 w-8" />
      </div>
      <h3 className="mt-4 text-sm font-semibold text-neutral-800 dark:text-neutral-200">
        欢迎使用工作区
      </h3>
      <p className="mt-1.5 max-w-sm text-xs text-neutral-400 dark:text-neutral-500">
        {hasProjects
          ? '请从左侧导航选择一个知识库项目查看其来源视频与发起会话，或选择一条历史会话查看基本信息。'
          : '还没有知识库项目。新建一个项目，再从侧边栏把正在观看的视频加入其中。'}
      </p>
      {!hasProjects && (
        <button
          type="button"
          data-testid="placeholder-create-project-btn"
          onClick={onCreateProject}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-blue-700"
        >
          <PlusIcon className="h-4 w-4" />
          <span>新建项目</span>
        </button>
      )}
    </div>
  );
}
