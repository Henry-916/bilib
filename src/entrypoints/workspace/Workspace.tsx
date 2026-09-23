import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Source } from '@/core/domain';
import { send, type Conversation } from '@/core/messaging';
import { downloadFile, exportConversationMarkdown } from '@/core/export';
import { useChat, type ChatEntry } from '@/entrypoints/sidepanel/useChat';
import { useConversations } from '@/entrypoints/sidepanel/useConversations';
import { useProjects, type Project } from '@/entrypoints/sidepanel/useProjects';
import { DownloadIcon, EditIcon, TrashIcon, XIcon } from '@/entrypoints/sidepanel/icons';
import { useHashRoute, type Route } from '@/ui/useHashRoute';
import { useTheme } from '@/ui/useTheme';
import { ContextPill } from '@/ui/components';
import { NavTree } from './NavTree';
import { ProjectMenu } from './ProjectMenu';
import { ConfirmAction } from './ConfirmAction';
import { ProjectKnowledgeSummaryLine } from './SourceKnowledge';
import { useWorkspaceSearch } from './useWorkspaceSearch';
import { WorkspaceSearchResults, type SourceContextChooser } from './WorkspaceSearchResults';
import { handleReferenceTimeAction } from '@/entrypoints/sidepanel/ReferenceList';
import type { WorkspaceSearchKnowledgeHit } from '@/core/messaging';
import { loadTranscriptFromDB } from '@/core/repositories/transcripts';
import { formatTimestamp, type Transcript, type VideoInfo } from '@/core/transcript';
import { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import { useProjectImportJob } from './useProjectImportJob';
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
  PlusIcon,
  RefreshIcon,
  VideoIcon,
} from './icons';
import type { MessageReference } from '@/core/references';

/**
 * Citation highlights in the source detail view follow the most recent
 * ASSISTANT message, wherever it sits in the list — not simply the last entry.
 * Reading only the last entry blanks every highlight while the user's new
 * question waits for its answer, which is wrong: the latest answer stays the
 * latest answer until a newer one replaces it.
 */
export function pickLatestAssistantReferences(entries: ChatEntry[]): MessageReference[] {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.role === 'assistant') return entry.references ?? [];
  }
  return [];
}

export type NavSelection =
  | { type: 'project'; id: string }
  | { type: 'source'; projectId: string; sourceId: string }
  | { type: 'conversation'; id: string }
  | null;

import { formatDate } from './formatDate';
export { formatDate };

export function formatConversationDate(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Result-shaped mutation replies carry failures inline instead of throwing. */
function assertOkReply(reply: unknown, fallback: string): void {
  if (reply && typeof reply === 'object' && (reply as { ok?: unknown }).ok === true) return;
  const error = reply && typeof reply === 'object' ? (reply as { error?: unknown }).error : undefined;
  throw new Error(typeof error === 'string' && error ? error : fallback);
}

export function Workspace() {
  useTheme();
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

  const activeReferences = useMemo(() => pickLatestAssistantReferences(chat.entries), [chat.entries]);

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

  const readingSource = useMemo(() => {
    if (route.type !== 'source') return null;
    return currentSources.find((s) => s.id === route.sourceId) ?? null;
  }, [route, currentSources]);

  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const transcriptReqGenRef = useRef(0);

  const readingVideo = useMemo<VideoInfo | null>(() => {
    if (!readingSource?.video) return null;
    const totalDurationMs =
      transcript?.cues && transcript.cues.length > 0
        ? transcript.cues[transcript.cues.length - 1]!.toMs
        : 0;
    return {
      tid: readingSource.video.tid,
      vid: readingSource.video.vid,
      url: readingSource.url ?? '',
      title: readingSource.title,
      durationMs: totalDurationMs,
    };
  }, [readingSource, transcript?.cues]);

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

  // Right Rail collapse state: manual only, in-memory (no auto-collapse, no storage persistence)
  const [isRightRailCollapsed, setIsRightRailCollapsed] = useState<boolean>(false);

  const handleToggleRightRail = useCallback((collapse: boolean) => {
    setIsRightRailCollapsed(collapse);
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

  const failedSources = useMemo(() => {
    return currentSources.filter((s) => {
      const status = knowledge.state?.byId?.[s.id];
      return status?.readiness === 'failed';
    });
  }, [currentSources, knowledge.state?.byId]);

  // Project editing state (inline form in overview header triggered via ProjectMenu)
  const [isEditingProject, setIsEditingProject] = useState(false);
  const [editProjectName, setEditProjectName] = useState('');
  const [editProjectDesc, setEditProjectDesc] = useState('');
  const [editProjectPending, setEditProjectPending] = useState(false);

  useEffect(() => {
    setIsEditingProject(false);
    setEditProjectName('');
    setEditProjectDesc('');
  }, [selectedProject?.id]);

  // Conversation title rename state
  const [renamingConversation, setRenamingConversation] = useState(false);
  const [conversationTitleDraft, setConversationTitleDraft] = useState('');
  const [savingConversationTitle, setSavingConversationTitle] = useState(false);

  useEffect(() => {
    setRenamingConversation(false);
    setConversationTitleDraft('');
  }, [activeChatConversation?.id]);

  const submitConversationRename = async () => {
    const targetConv = activeChatConversation;
    if (!targetConv || savingConversationTitle) return;
    setSavingConversationTitle(true);
    const ok = await handleRenameConversation(targetConv.id, conversationTitleDraft);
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
    <div className="flex h-screen w-screen overflow-hidden bg-panel text-fg antialiased">
      {/* Left Navigation Sidebar */}
      <NavTree
        isCollapsed={isNavCollapsed}
        projects={projects.projects}
        loadingProjects={projects.loading}
        conversations={conversations.conversations}
        loadingConversations={conversations.loading}
        selectedProjectId={
          navSelection?.type === 'project'
            ? navSelection.id
            : route.type === 'source'
              ? route.projectId
              : null
        }
        selectedConversationId={
          route.type === 'conversation' ? route.id : null
        }
        expandedProjects={expandedProjects}
        projectFormOpen={projectFormOpen}
        projectFormElement={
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
        }
        onNavigateHome={() => {
          closeSearch();
          navigate({ type: 'home' });
        }}
        onToggleCollapse={() => {
          setUserNavOverride(isNavCollapsed ? 'expanded' : 'collapsed');
        }}
        onSelectProject={(projectId) => {
          closeSearch();
          navigate({ type: 'project', id: projectId });
        }}
        onSelectConversation={(conversationId) => {
          closeSearch();
          conversations.select(conversationId);
          navigate({ type: 'conversation', id: conversationId });
        }}
        onToggleProjectExpand={(projectId) => {
          toggleProjectExpand(projectId);
        }}
        onNewConversationForProject={(project) => {
          void handleCreateProjectConversation(project);
        }}
        onOpenCreateProject={() => {
          setProjectFormError(null);
          setProjectFormOpen(true);
        }}
        onRefreshProjects={() => {
          void projects.refresh();
        }}
        onRefreshConversations={() => {
          void conversations.refresh();
        }}
        onExpandToProjects={() => {
          if (projects.projects[0]) {
            closeSearch();
            navigate({ type: 'project', id: projects.projects[0].id });
          } else {
            setUserNavOverride('expanded');
          }
        }}
        onExpandToConversations={() => {
          if (rootConversations[0]) {
            closeSearch();
            conversations.select(rootConversations[0].id);
            navigate({ type: 'conversation', id: rootConversations[0].id });
          } else {
            setUserNavOverride('expanded');
          }
        }}
      />

      {/* Middle Main Workspace (Center) */}
      <main
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-panel"
        data-testid="workspace-detail-pane"
      >
        {/* Top search bar & stats */}
        <div className="flex shrink-0 items-center justify-between gap-4 px-10 pt-4">
          <form
            role="search"
            data-testid="workspace-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              searchNavTokenRef.current += 1;
              setSearchNotice(null);
              setSourceChooser(null);
              setSearchNavBusy(false);
              void workspaceSearch.run(searchDraft);
            }}
            className={`flex h-9 w-full max-w-[520px] items-center gap-2 rounded-md bg-surface px-2 pl-3 border transition-colors ${
              searchActive || searchDraft.trim()
                ? 'border-[rgb(var(--vsub-accent-rgb)/0.4)]'
                : 'border-input'
            }`}
          >
            <span className="font-mono text-[11px] text-accent-label" aria-hidden="true">
              ✦
            </span>
            <label htmlFor="workspace-search-input" className="sr-only">
              搜索工作区
            </label>
            <input
              type="search"
              id="workspace-search-input"
              name="workspace-search"
              data-testid="workspace-search-input"
              aria-label="搜索工作区"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="搜索项目、来源、会话和知识…"
              className="flex-1 min-w-0 border-0 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
            />
            {searchDraft && (
              <button
                type="button"
                data-testid="workspace-search-clear-btn"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={() => {
                  setSearchDraft('');
                  if (searchActive) closeSearch();
                }}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-subtle hover:text-fg border-0 bg-transparent cursor-pointer"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
            <button
              type="submit"
              data-testid="workspace-search-submit"
              disabled={!searchDraft.trim()}
              className="shrink-0 rounded border border-[rgb(var(--vsub-accent-rgb)/0.16)] bg-transparent px-1.5 py-0.5 font-mono text-[9.5px] text-fg-faint transition hover:border-[rgb(var(--vsub-accent-rgb)/0.3)] hover:text-fg-muted disabled:opacity-40 cursor-pointer"
            >
              Enter
            </button>
          </form>
          <span className="font-mono text-[9.5px] tracking-[0.1em] text-fg-faint">
            {`${projects.projects.length} VOLUMES · ${conversations.conversations.length} CONVERSATIONS`}
          </span>
        </div>

        <div className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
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
            /* Source route keeps middle Chat pane intact */
            <div
              className="flex flex-1 min-h-0 flex-col overflow-hidden"
              data-testid="reading-chat-pane"
            >
              {activeChatConversation ? (
                <>
                  <div className="px-10 pt-8 shrink-0">
                    <div className="max-w-[760px] mx-auto">
                      <div className="flex items-end justify-between gap-4">
                        <div className="min-w-0">
                          <span className="font-mono text-[9.5px] tracking-[0.12em] text-fg-subtle">
                            CONVERSATION · {formatConversationDate(activeChatConversation.createdAt)}
                          </span>
                          {renamingConversation ? (
                            <form
                              data-testid="rename-conversation-form"
                              className="mt-2 flex items-center gap-2"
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
                                className="min-w-0 flex-1 rounded border border-[rgb(var(--vsub-accent-rgb)/0.3)] bg-surface px-2.5 py-1 font-serif text-[18px] text-fg outline-none focus:border-accent"
                                autoFocus
                              />
                              <button
                                type="submit"
                                data-testid="rename-conversation-submit"
                                disabled={savingConversationTitle || !conversationTitleDraft.trim()}
                                className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover transition-colors disabled:opacity-50 cursor-pointer border-0"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                disabled={savingConversationTitle}
                                onClick={() => setRenamingConversation(false)}
                                className="rounded px-2 py-1 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer bg-transparent border-0"
                              >
                                取消
                              </button>
                            </form>
                          ) : (
                            <h2
                              data-testid="conversation-title"
                              className="mt-2 font-serif text-[22px] font-normal leading-[1.35] text-fg truncate"
                            >
                              {activeChatConversation.title || '未命名会话'}
                            </h2>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          {!renamingConversation && (
                            <button
                              type="button"
                              data-testid="rename-conversation-btn"
                              onClick={() => {
                                setConversationTitleDraft(activeChatConversation.title || '');
                                setRenamingConversation(true);
                              }}
                              className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                            >
                              <EditIcon className="h-3.5 w-3.5" />
                              <span>重命名</span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="export-conversation-btn"
                            onClick={() => void handleExportConversation(activeChatConversation)}
                            className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                          >
                            <DownloadIcon className="h-3.5 w-3.5" />
                            <span>导出 Markdown</span>
                          </button>
                          <ConfirmAction
                            testId="delete-conversation-btn"
                            label="删除"
                            icon={<TrashIcon className="h-3.5 w-3.5" />}
                            message="连同全部消息删除？"
                            confirmLabel="确认删除"
                            onConfirm={() => handleDeleteConversation(activeChatConversation.id)}
                            className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] hover:text-danger transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                          />
                        </div>
                      </div>

                      {/* Readonly Knowledge Scope Bar */}
                      <div
                        className="font-sans flex items-center flex-wrap gap-2 mt-3 text-xs text-fg-subtle"
                        data-testid="conversation-context-pills"
                      >
                        {scopedProjectNames.length > 0 ? (
                          <>
                            <span
                              data-testid="context-pill"
                              title={scopedProjectNames[0]}
                              className="inline-flex items-center gap-1 h-[23px] bg-accent-soft rounded px-2"
                            >
                              <span className="font-sans text-xs text-accent-text">✦ {scopedProjectNames[0]}</span>
                            </span>
                            <span>
                              检索这一卷的全部{' '}
                              <span className="font-mono text-fg-body">{currentSources.length}</span> 个来源，其中{' '}
                              <span className="font-mono text-ok">{knowledge.state?.summary?.ready ?? 0}</span> 个可检索
                            </span>
                          </>
                        ) : (
                          <span>这段对话没有归入项目，只能查看。回到视频页的侧边栏可以继续聊。</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-1 min-h-0 flex-col">
                    <WorkspaceConversationChat
                      conversation={activeChatConversation}
                      chat={chat}
                      currentVideo={readingVideo}
                      currentCues={transcript?.cues}
                      sourceLang={transcript?.lang}
                    />
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-6 text-center space-y-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
                    <MessageSquareIcon className="h-6 w-6" />
                  </div>
                  <p className="text-xs text-fg-muted font-sans">该项目暂无关联会话，可在此新建会话进行提问</p>
                  {selectedProject && (
                    <button
                      type="button"
                      data-testid="reading-start-chat-btn"
                      disabled={isCreatingConv}
                      onClick={() => void handleCreateProjectConversation(selectedProject)}
                      className="inline-flex items-center gap-1.5 h-[34px] px-4 rounded border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft text-fg-strong text-[13px] hover:text-fg hover:border-[rgb(var(--vsub-accent-rgb)/0.34)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      <span>{isCreatingConv ? '正在创建…' : '开始对话'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : selectedProject ? (
            /* Project Overview State (Phase 2 §2.3 & §3.4) */
            <div
              className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden px-10 pt-11 pb-6"
              data-testid="project-detail"
            >
              <div
                className="max-w-[760px] w-full mx-auto flex flex-col flex-1 min-h-0 overflow-hidden"
                data-testid="project-overview-root"
              >
                <div className="sr-only" aria-hidden="true">
                  <ProjectKnowledgeSummaryLine
                    summary={knowledge.state?.summary ?? null}
                    error={knowledge.error ?? null}
                  />
                </div>
                {/* Header with Project Title, Description, and Actions */}
                <div className="flex items-end justify-between gap-6">
                  <div className="min-w-0">
                    <span className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label">
                      Volume Nº {(() => {
                        const idx = projects.projects.findIndex((p) => p.id === selectedProject.id);
                        return idx >= 0 ? String(idx + 1).padStart(2, '0') : '01';
                      })()}
                    </span>
                    <h2
                      data-testid="project-title"
                      className="mt-3 font-serif text-[28px] font-normal leading-[1.3] text-fg truncate"
                    >
                      {selectedProject.name}
                    </h2>
                    <p
                      data-testid="project-description"
                      className="mt-2 font-sans text-[13.5px] leading-[1.7] text-fg-muted"
                    >
                      {selectedProject.description || '暂无项目描述'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="create-project-conversation-btn"
                      disabled={isCreatingConv}
                      onClick={() => void handleCreateProjectConversation(selectedProject)}
                      className="inline-flex items-center gap-1.5 h-[34px] px-4 rounded border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft text-fg-strong text-[13px] hover:text-fg hover:border-[rgb(var(--vsub-accent-rgb)/0.34)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      <span>{isCreatingConv ? '创建中…' : '新会话'}</span>
                    </button>
                    <ProjectMenu
                      onRename={() => {
                        setEditProjectName(selectedProject.name);
                        setEditProjectDesc(selectedProject.description || '');
                        setIsEditingProject(true);
                      }}
                      onEditDescription={() => {
                        setEditProjectName(selectedProject.name);
                        setEditProjectDesc(selectedProject.description || '');
                        setIsEditingProject(true);
                      }}
                      onDelete={() => handleDeleteProject(selectedProject.id)}
                    />
                  </div>
                </div>

                {/* Inline Edit Form when opened from ⋯ menu */}
                {isEditingProject && (
                  <form
                    data-testid="edit-project-form"
                    className="mt-4 mb-2 space-y-2 rounded-lg border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-surface p-2.5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const trimmed = editProjectName.trim();
                      if (!trimmed || editProjectPending) return;
                      setEditProjectPending(true);
                      try {
                        const res = await handleUpdateProject(
                          selectedProject.id,
                          trimmed,
                          editProjectDesc.trim(),
                        );
                        if (res !== false) {
                          setIsEditingProject(false);
                        }
                      } finally {
                        setEditProjectPending(false);
                      }
                    }}
                  >
                    <input
                      type="text"
                      id="edit-project-form-name"
                      name="edit-project-form-name"
                      aria-label="项目名称"
                      data-testid="edit-project-form-name"
                      placeholder="项目名称"
                      value={editProjectName}
                      disabled={editProjectPending}
                      onChange={(e) => setEditProjectName(e.target.value)}
                      className="w-full rounded-md border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-surface px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                    />
                    <input
                      type="text"
                      id="edit-project-form-description"
                      name="edit-project-form-description"
                      aria-label="项目描述（选填）"
                      data-testid="edit-project-form-description"
                      placeholder="项目描述（选填）"
                      value={editProjectDesc}
                      disabled={editProjectPending}
                      onChange={(e) => setEditProjectDesc(e.target.value)}
                      className="w-full rounded-md border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-surface px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                    />
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setIsEditingProject(false)}
                        disabled={editProjectPending}
                        className="rounded px-2.5 py-1 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer bg-transparent border-0"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        data-testid="edit-project-form-submit"
                        disabled={editProjectPending || !editProjectName.trim()}
                        className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer border-0"
                      >
                        {editProjectPending ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Error lines */}
                {projectActionError && (
                  <div
                    role="alert"
                    data-testid="project-action-error"
                    className="mt-2 text-xs text-danger"
                  >
                    <span>{projectActionError}</span>
                  </div>
                )}
                {createConvError && (
                  <p role="alert" className="mt-2 text-xs text-danger">
                    {createConvError}
                  </p>
                )}

                {/* Single-line Stats: N 个来源 · N 个可检索 · N 个未就绪 */}
                <div className="font-sans mt-[22px] flex items-baseline flex-wrap gap-x-3.5 gap-y-1.5 text-[13px] text-fg-muted">
                  <span data-testid="project-overview-stat-sources">
                    <span className="font-mono text-[15px] text-fg">{overviewTotalSources}</span> 个来源
                  </span>
                  <span className="text-fg-faint">·</span>
                  <span data-testid="project-overview-stat-indexed">
                    <span className="font-mono text-[15px] text-ok">{overviewIndexedSources}</span> 个可检索
                  </span>
                  <span className="text-fg-faint">·</span>
                  <span data-testid="project-overview-stat-pending">
                    <span className="font-mono text-[15px] text-warn">{overviewPendingCount}</span> 个未就绪
                  </span>
                </div>

                {/* Failed sources summary line */}
                {failedSources.length === 1 && (
                  <div className="font-sans mt-2 flex items-center gap-2.5 text-[12.5px] text-fg-subtle">
                    <span className="h-1.5 w-1.5 rounded-full bg-danger shrink-0" aria-hidden="true" />
                    <span className="truncate">「{failedSources[0]!.title}」建立失败</span>
                    <button
                      type="button"
                      data-testid={`project-overview-retry-${failedSources[0]!.id}`}
                      onClick={() => void knowledge.retry(failedSources[0]!.id)}
                      className="shrink-0 border-0 bg-transparent p-0 text-[12.5px] text-accent-text hover:text-accent-hover transition-colors cursor-pointer"
                    >
                      重试
                    </button>
                  </div>
                )}
                {failedSources.length > 1 && (
                  <div className="font-sans mt-2 flex items-center gap-2.5 text-[12.5px] text-fg-subtle">
                    <span className="h-1.5 w-1.5 rounded-full bg-danger shrink-0" aria-hidden="true" />
                    <span className="truncate">{failedSources.length} 个来源建立失败，可在右侧来源列表逐个重试</span>
                  </div>
                )}

                {/* Recent Conversations */}
                <div className="flex items-baseline justify-between mt-10">
                  <span className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label">
                    Recent Conversations
                  </span>
                  <span className="font-sans text-xs text-fg-subtle">
                    {recentProjectConvs.length} 段
                  </span>
                </div>

                {recentProjectConvs.length === 0 ? (
                  <div className="mt-2.5 rounded-[6px] border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.2)] p-6 text-center text-xs text-fg-subtle">
                    该项目暂无对话，在下方输入框开始第一段对话
                  </div>
                ) : (
                  <div className="mt-2.5 flex flex-col gap-0.5">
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
                        className="flex items-start justify-between gap-4 p-3 -mx-3.5 rounded hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] transition-colors text-left border-0 bg-transparent cursor-pointer w-full text-inherit"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block font-serif text-[15px] text-fg truncate">
                            {conv.title || '未命名会话'}
                          </span>
                          <span className="block font-serif tracking-[0.02em] text-[12.5px] text-fg-subtle truncate mt-1">
                            {overviewSummaries[conv.id] || '无消息记录'}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-fg-subtle pt-0.5">
                          {formatDate(conv.updatedAt || conv.createdAt)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex-1 min-h-[24px]" />

                {/* Bottom Composer Dock */}
                <div className="pb-6">
                  <div className="bg-surface border border-input rounded-[7px] p-[5px_6px_6px_6px] shadow-[var(--vsub-shadow-dock)]">
                    <label htmlFor="project-overview-composer" className="sr-only">
                      提问
                    </label>
                    <textarea
                      id="project-overview-composer"
                      data-testid="project-overview-composer"
                      rows={2}
                      value={overviewDraft}
                      disabled={isCreatingOverviewConv}
                      placeholder="向这一卷提问，开始一段新会话…"
                      onChange={(e) => setOverviewDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleOverviewComposerSend();
                        }
                      }}
                      className="w-full resize-none border-0 bg-transparent p-[8px_9px_6px_9px] font-serif text-[14.5px] leading-[1.6] text-fg placeholder:text-fg-subtle outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1 h-[23px] bg-accent-soft rounded px-2 text-accent-text text-xs font-sans">
                          ✦ {selectedProject.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        data-testid="project-overview-send-btn"
                        aria-label="发送"
                        title="发送（Enter）· 换行（Shift+Enter）"
                        disabled={!overviewDraft.trim() || isCreatingOverviewConv}
                        onClick={() => void handleOverviewComposerSend()}
                        className={`w-[30px] h-[30px] shrink-0 flex items-center justify-center rounded border-0 cursor-pointer transition-colors ${
                          overviewDraft.trim() && !isCreatingOverviewConv
                            ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                            : 'bg-[rgb(var(--vsub-accent-rgb)/0.1)] text-fg-muted disabled:cursor-not-allowed disabled:opacity-60'
                        }`}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M14 5l7 7-7 7M21 12H3" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  {overviewComposerError && (
                    <p role="alert" className="mt-1 text-xs text-danger">
                      {overviewComposerError}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : selectedConversation ? (
            /* Conversation Chat View (§3.5) */
            <div
              className="flex flex-1 min-h-0 flex-col overflow-hidden"
              data-testid="conversation-detail"
            >
              {/* Header */}
              <div className="px-10 pt-8 shrink-0">
                <div className="max-w-[760px] mx-auto">
                  <div className="flex items-end justify-between gap-4">
                    <div className="min-w-0">
                      <span className="font-mono text-[9.5px] tracking-[0.12em] text-fg-subtle">
                        CONVERSATION · {formatConversationDate(selectedConversation.createdAt)}
                      </span>
                      {renamingConversation ? (
                        <form
                          data-testid="rename-conversation-form"
                          className="mt-2 flex items-center gap-2"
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
                            className="min-w-0 flex-1 rounded border border-[rgb(var(--vsub-accent-rgb)/0.3)] bg-surface px-2.5 py-1 font-serif text-[18px] text-fg outline-none focus:border-accent"
                            autoFocus
                          />
                          <button
                            type="submit"
                            data-testid="rename-conversation-submit"
                            disabled={savingConversationTitle || !conversationTitleDraft.trim()}
                            className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover transition-colors disabled:opacity-50 cursor-pointer border-0"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            disabled={savingConversationTitle}
                            onClick={() => setRenamingConversation(false)}
                            className="rounded px-2 py-1 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer bg-transparent border-0"
                          >
                            取消
                          </button>
                        </form>
                      ) : (
                        <h2
                          data-testid="conversation-title"
                          className="mt-2 font-serif text-[22px] font-normal leading-[1.35] text-fg truncate"
                        >
                          {selectedConversation.title || '未命名会话'}
                        </h2>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {!renamingConversation && (
                        <button
                          type="button"
                          data-testid="rename-conversation-btn"
                          onClick={() => {
                            setConversationTitleDraft(selectedConversation.title || '');
                            setRenamingConversation(true);
                          }}
                          className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                        >
                          <EditIcon className="h-3.5 w-3.5" />
                          <span>重命名</span>
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="export-conversation-btn"
                        onClick={() => void handleExportConversation(selectedConversation)}
                        className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                      >
                        <DownloadIcon className="h-3.5 w-3.5" />
                        <span>导出 Markdown</span>
                      </button>
                      <ConfirmAction
                        testId="delete-conversation-btn"
                        label="删除"
                        icon={<TrashIcon className="h-3.5 w-3.5" />}
                        message="连同全部消息删除？"
                        confirmLabel="确认删除"
                        onConfirm={() => handleDeleteConversation(selectedConversation.id)}
                        className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded text-fg-muted hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] hover:text-danger transition-colors text-[12.5px] font-sans border-0 bg-transparent cursor-pointer"
                      />
                    </div>
                  </div>

                  {/* Readonly Knowledge Scope Bar */}
                  <div
                    className="font-sans flex items-center flex-wrap gap-2 mt-3 text-xs text-fg-subtle"
                    data-testid="conversation-context-pills"
                  >
                    {scopedProjectNames.length > 0 ? (
                      <>
                        <span
                          data-testid="context-pill"
                          title={scopedProjectNames[0]}
                          className="inline-flex items-center gap-1 h-[23px] bg-accent-soft rounded px-2"
                        >
                          <span className="font-sans text-xs text-accent-text">✦ {scopedProjectNames[0]}</span>
                        </span>
                        <span>
                          检索这一卷的全部{' '}
                          <span className="font-mono text-fg-body">{currentSources.length}</span> 个来源，其中{' '}
                          <span className="font-mono text-ok">{knowledge.state?.summary?.ready ?? 0}</span> 个可检索
                        </span>
                      </>
                    ) : (
                      <span>这段对话没有归入项目，只能查看。回到视频页的侧边栏可以继续聊。</span>
                    )}
                  </div>
                </div>
              </div>

              {conversationActionError && (
                <div
                  role="alert"
                  data-testid="conversation-action-error"
                  className="px-10 pt-2 text-xs text-danger"
                >
                  <div className="max-w-[760px] mx-auto">
                    <span>{conversationActionError}</span>
                  </div>
                </div>
              )}

              {/* Chat View */}
              <div className="flex flex-1 min-h-0 flex-col">
                <WorkspaceConversationChat
                  conversation={selectedConversation}
                  chat={chat}
                />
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
        </div>
      </main>

      {/* Right Column (ContextRail) */}
      {route.type !== 'home' && (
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
          collapsed={isRightRailCollapsed}
          onToggleCollapse={handleToggleRightRail}
          activeSource={route.type === 'source' ? readingSource : null}
          transcript={route.type === 'source' ? transcript : null}
          transcriptLoading={route.type === 'source' ? (loadingSources || transcriptLoading) : false}
          transcriptError={route.type === 'source' ? transcriptError : null}
          activeReferences={activeReferences}
          onBackToSources={() => {
            if (effectiveProjectId) {
              navigate({ type: 'project', id: effectiveProjectId });
            } else {
              navigate({ type: 'home' });
            }
          }}
        />
      )}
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
    'w-full rounded-md border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-surface px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent focus:ring-1 focus:ring-accent';

  return (
    <form
      data-testid={testId}
      className="mb-2 space-y-2 rounded-lg border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-surface p-2.5"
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
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={pending}
          className="rounded px-2.5 py-1 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer bg-transparent border-0"
        >
          取消
        </button>
        <button
          type="submit"
          data-testid={`${testId}-submit`}
          disabled={pending || !name.trim()}
          className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer border-0"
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
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[rgb(var(--vsub-accent-rgb)/0.08)] text-accent">
        <LayersIcon className="h-8 w-8" />
      </div>
      <h3 className="mt-4 text-sm font-semibold text-fg">
        欢迎使用工作区
      </h3>
      <p className="mt-1.5 max-w-sm text-xs text-fg-muted">
        {hasProjects
          ? '请从左侧导航选择一个知识库项目查看其来源视频与发起会话，或选择一条历史会话查看基本信息。'
          : '还没有知识库项目。新建一个项目，再从侧边栏把正在观看的视频加入其中。'}
      </p>
      {!hasProjects && (
        <button
          type="button"
          data-testid="placeholder-create-project-btn"
          onClick={onCreateProject}
          className="mt-4 inline-flex items-center gap-1.5 rounded bg-accent px-3.5 py-2 text-xs font-medium text-accent-fg shadow-xs transition hover:bg-accent-hover border-0 cursor-pointer"
        >
          <PlusIcon className="h-4 w-4" />
          <span>新建项目</span>
        </button>
      )}
    </div>
  );
}
