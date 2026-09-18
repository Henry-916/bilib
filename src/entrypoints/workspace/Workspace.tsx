import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Source } from '@/core/domain';
import { send, type Conversation, type Theme } from '@/core/messaging';
import { downloadFile, exportConversationMarkdown } from '@/core/export';
import { ConversationProjectScopeDrawer } from '@/entrypoints/sidepanel/ConversationProjectScopeDrawer';
import { useConversations } from '@/entrypoints/sidepanel/useConversations';
import { useProjects, type Project } from '@/entrypoints/sidepanel/useProjects';
import { DownloadIcon, EditIcon, TrashIcon } from '@/entrypoints/sidepanel/icons';
import { useTheme } from '@/ui/useTheme';
import { useHashRoute, type Route } from '@/ui/useHashRoute';
import { ConfirmAction } from './ConfirmAction';
import { ProjectKnowledgeSummaryLine, SourceKnowledgeStatusView } from './SourceKnowledge';
import { ProjectKnowledgeExplorer } from './ProjectKnowledgeExplorer';
import { useProjectKnowledgeExplorer } from './useProjectKnowledgeExplorer';
import { useWorkspaceSearch } from './useWorkspaceSearch';
import { WorkspaceSearchResults, type SourceContextChooser } from './WorkspaceSearchResults';
import { handleReferenceTimeAction } from '@/entrypoints/sidepanel/ReferenceList';
import type { WorkspaceSearchKnowledgeHit } from '@/core/messaging';
import { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import { ProjectImportJobPanel } from './ProjectImportJobPanel';
import { useProjectImportJob } from './useProjectImportJob';
import { WorkspaceConversationChat } from './WorkspaceConversationChat';
import {
  AlertCircleIcon,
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
  | { type: 'conversation'; id: string }
  | null;

export function formatDate(timestamp?: number): string {
  if (!timestamp) return '未知时间';
  try {
    return new Date(timestamp).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(timestamp).toLocaleString();
  }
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
    return null;
  }, [route]);

  // Sync selectedConversation with conversations.select
  useEffect(() => {
    if (route.type === 'conversation') {
      conversations.select(route.id);
    }
  }, [route, conversations.select]);

  // Selected project sources state guarded with generation tracking
  const [sources, setSources] = useState<Source[]>([]);
  const [loadingSources, setLoadingSources] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const sourceReqGenRef = useRef(0);
  const isMountedRef = useRef(true);

  // Creating project conversation state
  const [isCreatingConv, setIsCreatingConv] = useState(false);
  const [createConvError, setCreateConvError] = useState<string | null>(null);

  // Scope editing drawer state
  const [showScopeDrawer, setShowScopeDrawer] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sourceReqGenRef.current += 1;
    };
  }, []);

  const selectedProject =
    navSelection?.type === 'project'
      ? projects.projects.find((p) => p.id === navSelection.id) ?? null
      : null;

  const selectedConversation =
    navSelection?.type === 'conversation'
      ? conversations.conversations.find((c) => c.id === navSelection.id) ?? null
      : null;

  const selectedProjectIdRef = useRef<string | null>(null);
  selectedProjectIdRef.current = selectedProject?.id ?? null;

  // The job hook re-reads Sources and readiness once a running job settles.
  const importJob = useProjectImportJob(selectedProject?.id ?? null, () => {
    const projectId = selectedProjectIdRef.current;
    if (!projectId) return;
    void loadProjectSources(projectId);
    void knowledge.refresh();
  });
  const workspaceSearch = useWorkspaceSearch();
  const knowledge = useProjectKnowledgeStatus(selectedProject?.id ?? null, {
    keepPolling: importJob.active,
  });

  // Load sources for a project with stale-response and unmount guards
  const loadProjectSources = useCallback(async (projectId: string) => {
    const currentGen = ++sourceReqGenRef.current;
    setLoadingSources(true);
    setSourcesError(null);
    try {
      const list = await send({ type: 'GET_PROJECT_SOURCES', projectId });
      if (!isMountedRef.current || currentGen !== sourceReqGenRef.current) return;
      setSources(list);
    } catch (err) {
      if (!isMountedRef.current || currentGen !== sourceReqGenRef.current) return;
      setSourcesError(err instanceof Error ? err.message : String(err));
      setSources([]);
    } finally {
      if (isMountedRef.current && currentGen === sourceReqGenRef.current) {
        setLoadingSources(false);
      }
    }
  }, []);

  useEffect(() => {
    if (selectedProject) {
      void loadProjectSources(selectedProject.id);
    } else {
      sourceReqGenRef.current += 1;
      setSources([]);
      setSourcesError(null);
      setLoadingSources(false);
    }
  }, [selectedProject?.id, loadProjectSources]);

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

  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectFormError, setProjectFormError] = useState<string | null>(null);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [projectActionError, setProjectActionError] = useState<string | null>(null);
  const [conversationActionError, setConversationActionError] = useState<string | null>(null);

  useEffect(() => {
    setProjectActionError(null);
    setConversationActionError(null);
    setCreateConvError(null);
  }, [navSelection?.type, navSelection?.id]);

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
      setSources((prev) => prev.filter((s) => s.id !== sourceId));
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
    setPendingBrowse({ projectId, sourceId, title, nonce: Date.now() });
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

      {/* Two-Column Desktop-Responsive Layout */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Left Navigation Sidebar */}
        <aside className="flex w-full shrink-0 flex-col border-b border-neutral-200/80 bg-neutral-50/50 md:w-80 md:min-w-[280px] md:max-w-xs md:border-b-0 md:border-r dark:border-neutral-800 dark:bg-neutral-900/60">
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
                      navSelection?.type === 'project' && navSelection.id === project.id;
                    return (
                      <button
                        key={project.id}
                        type="button"
                        data-testid={`project-nav-item-${project.id}`}
                        onClick={() => {
                          closeSearch();
                          navigate({ type: 'project', id: project.id });
                        }}
                        className={`group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-all ${
                          isSelected
                            ? 'bg-blue-50 text-blue-900 shadow-xs ring-1 ring-blue-500/20 dark:bg-blue-950/40 dark:text-blue-200 dark:ring-blue-400/20'
                            : 'text-neutral-700 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-800/60'
                        }`}
                      >
                        <FolderIcon
                          className={`mt-0.5 h-4 w-4 shrink-0 transition-colors ${
                            isSelected
                              ? 'text-blue-600 dark:text-blue-400'
                              : 'text-neutral-400 group-hover:text-neutral-600 dark:text-neutral-500 dark:group-hover:text-neutral-300'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium leading-snug">
                            {project.name}
                          </div>
                          {project.description && (
                            <div className="mt-0.5 truncate text-[11px] text-neutral-400 dark:text-neutral-500">
                              {project.description}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Conversations List Section */}
            <section data-testid="nav-conversations-section">
              <div className="mb-2 flex items-center justify-between px-2 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-neutral-700 dark:text-neutral-300">
                  <MessageSquareIcon className="h-3.5 w-3.5 text-purple-600 dark:text-purple-400" />
                  <span>会话记录</span>
                  <span className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                    {conversations.conversations.length}
                  </span>
                </div>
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
              </div>

              {conversations.loading && conversations.conversations.length === 0 ? (
                <div className="py-4 text-center text-xs text-neutral-400 dark:text-neutral-500">
                  正在加载会话…
                </div>
              ) : conversations.conversations.length === 0 ? (
                <div className="rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
                  暂无持久化会话
                </div>
              ) : (
                <div className="space-y-1">
                  {conversations.conversations.map((conv) => {
                    const isSelected =
                      navSelection?.type === 'conversation' && navSelection.id === conv.id;
                    const hasProjectScope =
                      Array.isArray(conv.projectIds) && conv.projectIds.length > 0;
                    return (
                      <button
                        key={conv.id}
                        type="button"
                        data-testid={`conversation-nav-item-${conv.id}`}
                        onClick={() => {
                          closeSearch();
                          conversations.select(conv.id);
                          navigate({ type: 'conversation', id: conv.id });
                        }}
                        className={`group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-all ${
                          isSelected
                            ? 'bg-purple-50 text-purple-900 shadow-xs ring-1 ring-purple-500/20 dark:bg-purple-950/40 dark:text-purple-200 dark:ring-purple-400/20'
                            : 'text-neutral-700 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-800/60'
                        }`}
                      >
                        <MessageSquareIcon
                          className={`mt-0.5 h-4 w-4 shrink-0 transition-colors ${
                            isSelected
                              ? 'text-purple-600 dark:text-purple-400'
                              : 'text-neutral-400 group-hover:text-neutral-600 dark:text-neutral-500 dark:group-hover:text-neutral-300'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium leading-snug">
                            {conv.title || '未命名会话'}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[10px] text-neutral-400 dark:text-neutral-500">
                            {hasProjectScope && (
                              <span className="rounded bg-blue-100 px-1 py-0.2 font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                                项目关联 ({conv.projectIds.length})
                              </span>
                            )}
                            {conv.video && (
                              <span className="rounded bg-neutral-100 px-1 py-0.2 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                                视频会话
                              </span>
                            )}
                            <span className="truncate">{formatDate(conv.updatedAt)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </aside>

        {/* Right Detail Pane */}
        <main
          className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white p-6 md:p-8 dark:bg-neutral-900"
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
          ) : selectedProject ? (
            <ProjectDetail
              key={selectedProject.id}
              project={selectedProject}
              sources={sources}
              loadingSources={loadingSources}
              sourcesError={sourcesError}
              onRefreshSources={() => {
                void loadProjectSources(selectedProject.id);
                void knowledge.refresh();
                void importJob.refresh();
              }}
              knowledge={knowledge}
              importJob={importJob}
              onCreateConversation={() => void handleCreateProjectConversation(selectedProject)}
              isCreatingConv={isCreatingConv}
              createConvError={createConvError}
              actionError={projectActionError}
              onUpdateProject={(name, description) =>
                handleUpdateProject(selectedProject.id, name, description)
              }
              onDeleteProject={() => handleDeleteProject(selectedProject.id)}
              onRemoveSource={(sourceId) => handleRemoveSource(selectedProject.id, sourceId)}
              pendingBrowse={pendingBrowse?.projectId === selectedProject.id ? pendingBrowse : null}
              onPendingBrowseConsumed={() => setPendingBrowse(null)}
            />
          ) : selectedConversation ? (
            <ConversationDetail
              key={selectedConversation.id}
              conversation={selectedConversation}
              allProjects={projects.projects}
              onOpenScopeDrawer={() => setShowScopeDrawer(true)}
              actionError={conversationActionError}
              onRename={(title) => handleRenameConversation(selectedConversation.id, title)}
              onDelete={() => handleDeleteConversation(selectedConversation.id)}
              onExport={() => handleExportConversation(selectedConversation)}
            />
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
      </div>

      <ConversationProjectScopeDrawer
        isOpen={showScopeDrawer}
        onClose={() => setShowScopeDrawer(false)}
        activeConversation={selectedConversation}
        saveHistory={conversations.saveHistory}
        setProjectIds={conversations.setProjectIds}
      />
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
        data-testid={`${testId}-name`}
        placeholder="项目名称"
        value={name}
        disabled={pending}
        onChange={(e) => setName(e.target.value)}
        className={inputClass}
      />
      <input
        type="text"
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

function ProjectDetail({
  project,
  sources,
  loadingSources,
  sourcesError,
  onRefreshSources,
  onCreateConversation,
  isCreatingConv,
  createConvError,
  actionError,
  onUpdateProject,
  onDeleteProject,
  onRemoveSource,
  knowledge,
  importJob,
  pendingBrowse,
  onPendingBrowseConsumed,
}: {
  project: Project;
  sources: Source[];
  loadingSources: boolean;
  sourcesError: string | null;
  onRefreshSources: () => void;
  onCreateConversation: () => void;
  isCreatingConv: boolean;
  createConvError: string | null;
  actionError: string | null;
  onUpdateProject: (name: string, description: string) => Promise<boolean>;
  onDeleteProject: () => Promise<void>;
  onRemoveSource: (sourceId: string) => Promise<void>;
  knowledge: ReturnType<typeof useProjectKnowledgeStatus>;
  importJob: ReturnType<typeof useProjectImportJob>;
  /** A Source to open in the explorer, requested by a Workspace search result. */
  pendingBrowse?: { sourceId: string; title: string; nonce: number } | null;
  onPendingBrowseConsumed?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const explorer = useProjectKnowledgeExplorer(project.id);

  // The chunk read below is scoped to this Project by the worker, so a Source
  // that left the Project in the meantime shows the not-found error.
  useEffect(() => {
    if (!pendingBrowse) return;
    void explorer.openSource(pendingBrowse.sourceId, pendingBrowse.title);
    onPendingBrowseConsumed?.();
  }, [pendingBrowse?.nonce]);
  const [saving, setSaving] = useState(false);

  return (
    <div className="max-w-4xl space-y-6" data-testid="project-detail">
      {/* Project Header */}
      <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/50 p-5 dark:border-neutral-800 dark:bg-neutral-800/40">
        {editing ? (
          <ProjectForm
            testId="edit-project-form"
            submitLabel="保存"
            initialName={project.name}
            initialDescription={project.description ?? ''}
            pending={saving}
            error={actionError}
            onSubmit={async (name, description) => {
              setSaving(true);
              const ok = await onUpdateProject(name, description);
              setSaving(false);
              if (ok) setEditing(false);
              return ok;
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-blue-100 p-1.5 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <FolderIcon className="h-5 w-5" />
              </span>
              <h2 className="truncate text-lg font-bold text-neutral-900 dark:text-neutral-100">
                {project.name}
              </h2>
            </div>
            {project.description ? (
              <p className="mt-2 text-xs text-neutral-600 dark:text-neutral-400">
                {project.description}
              </p>
            ) : (
              <p className="mt-2 text-xs italic text-neutral-400 dark:text-neutral-500">
                暂无项目描述
              </p>
            )}
            <div className="mt-3">
              <ProjectKnowledgeSummaryLine
                summary={knowledge.state?.summary ?? null}
                error={knowledge.error}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-neutral-400 dark:text-neutral-500">
              <span className="font-mono">ID: {project.id}</span>
              <span>创建时间: {formatDate(project.createdAt)}</span>
              <span>更新时间: {formatDate(project.updatedAt)}</span>
            </div>
          </div>

          {/* Project Action Button */}
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="edit-project-btn"
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              <EditIcon className="h-3.5 w-3.5" />
              <span>编辑</span>
            </button>
            <ConfirmAction
              testId="delete-project-btn"
              label="删除项目"
              icon={<TrashIcon className="h-3.5 w-3.5" />}
              message={`删除「${project.name}」？来源的项目归属会被移除，仅属于此项目的知识会被清理，会话保留但不再关联此项目。`}
              onConfirm={onDeleteProject}
            />
            <button
              type="button"
              data-testid="create-project-conversation-btn"
              onClick={onCreateConversation}
              disabled={isCreatingConv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-all hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
              title="为此知识库项目新建一个专有会话"
            >
              <PlusIcon className="h-4 w-4" />
              <span>{isCreatingConv ? '正在创建会话…' : '新建项目会话'}</span>
            </button>
          </div>
        </div>
        )}

        {actionError && !editing && (
          <div
            role="alert"
            data-testid="project-action-error"
            className="mt-3 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            <span>{actionError}</span>
          </div>
        )}

        {createConvError && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            <span>{createConvError}</span>
          </div>
        )}
      </div>

      <ProjectKnowledgeExplorer explorer={explorer} />

      <ProjectImportJobPanel
        job={importJob.job}
        busy={importJob.busy}
        actionError={importJob.actionError}
        onCancel={() => void importJob.cancel()}
        onRetry={() => void importJob.retry()}
      />

      {/* Sources List Section */}
      <div className="space-y-3" data-testid="project-sources-section">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <VideoIcon className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              关联来源视频
            </h3>
            <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
              {sources.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onRefreshSources}
            disabled={loadingSources}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            title="刷新来源列表"
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${loadingSources ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>

        {sourcesError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
          >
            <AlertCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
            <div>
              <p className="font-semibold">加载来源失败</p>
              <p className="mt-0.5 break-words">{sourcesError}</p>
            </div>
          </div>
        )}

        {loadingSources && sources.length === 0 ? (
          <div className="rounded-xl border border-neutral-200/80 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
            正在读取该项目的知识来源…
          </div>
        ) : sources.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200/80 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
            <VideoIcon className="mx-auto mb-2 h-8 w-8 text-neutral-300 dark:text-neutral-600" />
            <p className="font-medium text-neutral-600 dark:text-neutral-400">暂无关联的来源视频</p>
            <p className="mt-1 text-[11px]">可在侧边栏中将当前浏览的视频加入此项目。</p>
          </div>
        ) : (
          <div className="space-y-2">
            {sources.map((source) => (
              <div
                key={source.id}
                data-testid={`source-item-${source.id}`}
                className="flex flex-col gap-2 rounded-xl border border-neutral-200/70 bg-neutral-50/40 p-3.5 transition hover:border-neutral-300 dark:border-neutral-800 dark:bg-neutral-800/30 dark:hover:border-neutral-700 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5">
                    {source.url ? (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="source-url-link"
                        className="group inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-neutral-800 hover:text-blue-600 dark:text-neutral-200 dark:hover:text-blue-400"
                        title={source.title || source.url}
                      >
                        <span className="truncate underline-offset-2 group-hover:underline">
                          {source.title || source.url}
                        </span>
                        <ExternalLinkIcon className="h-3 w-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
                      </a>
                    ) : (
                      <span className="truncate text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                        {source.title || '未知来源'}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-neutral-400 dark:text-neutral-500">
                    <span className="truncate">{source.canonicalKey}</span>
                    {source.video && (
                      <span className="rounded bg-neutral-200/60 px-1 py-0.2 text-[10px] text-neutral-600 dark:bg-neutral-700/60 dark:text-neutral-300">
                        {source.video.tid} : {source.video.vid}
                      </span>
                    )}
                  </div>
                  <SourceKnowledgeStatusView
                    sourceId={source.id}
                    status={knowledge.state?.byId[source.id]}
                    retryPending={knowledge.pendingRetries.has(source.id)}
                    retryError={knowledge.retryErrors[source.id]}
                    onRetry={() => void knowledge.retry(source.id)}
                  />
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2 text-right text-[11px] text-neutral-400 dark:text-neutral-500 sm:flex-col sm:items-end sm:gap-1">
                  <span className="inline-flex items-center gap-1">
                    <ClockIcon className="h-3 w-3" />
                    <span>{formatDate(source.createdAt)}</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    {knowledge.state?.byId[source.id]?.readiness === 'ready' && (
                      <button
                        type="button"
                        data-testid={`browse-source-knowledge-${source.id}`}
                        onClick={() => void explorer.openSource(source.id, source.title || source.url)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-500 transition hover:bg-neutral-100 hover:text-blue-600 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-blue-400"
                      >
                        <span>查看知识</span>
                      </button>
                    )}
                    {source.url && (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`open-source-${source.id}`}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-500 transition hover:bg-neutral-100 hover:text-blue-600 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-blue-400"
                      >
                        <ExternalLinkIcon className="h-3 w-3" />
                        <span>打开原视频</span>
                      </a>
                    )}
                    <ConfirmAction
                      testId={`remove-source-${source.id}`}
                      label="移除"
                      message="仅从当前项目移除；其他项目中的同一来源与知识不受影响。"
                      confirmLabel="确认移除"
                      onConfirm={async () => {
                        await onRemoveSource(source.id);
                        // Results read before the removal may include this Source.
                        if (explorer.browse.sourceId === source.id) explorer.closeSource();
                        if (explorer.search.query) void explorer.runSearch(explorer.search.query);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-500 transition hover:bg-red-50 hover:text-red-600 dark:text-neutral-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- Conversation Detail */

function ConversationDetail({
  conversation,
  allProjects,
  onOpenScopeDrawer,
  actionError,
  onRename,
  onDelete,
  onExport,
}: {
  conversation: Conversation;
  allProjects: Project[];
  onOpenScopeDrawer: () => void;
  actionError: string | null;
  onRename: (title: string) => Promise<boolean>;
  onDelete: () => Promise<void>;
  onExport: () => Promise<void>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  // A project removed from the durable list no longer resolves to a name; it
  // is dropped rather than rendered as a raw id.
  const scopedProjectNames = conversation.projectIds
    .map((pid) => allProjects.find((p) => p.id === pid)?.name ?? (allProjects.length ? null : pid))
    .filter((name): name is string => Boolean(name));

  const submitRename = async () => {
    if (savingTitle) return;
    setSavingTitle(true);
    const ok = await onRename(titleDraft);
    setSavingTitle(false);
    if (ok) setRenaming(false);
  };

  return (
    <div className="max-w-4xl space-y-6" data-testid="conversation-detail">
      {/* Header */}
      <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/50 p-5 dark:border-neutral-800 dark:bg-neutral-800/40">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="rounded-md bg-purple-100 p-1.5 text-purple-600 dark:bg-purple-950/60 dark:text-purple-400">
              <MessageSquareIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              {renaming ? (
                <form
                  data-testid="rename-conversation-form"
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRename();
                  }}
                >
                  <input
                    type="text"
                    data-testid="rename-conversation-input"
                    value={titleDraft}
                    disabled={savingTitle}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    className="min-w-0 flex-1 rounded-md border border-blue-400 bg-white px-2 py-1 text-sm text-neutral-900 outline-none dark:bg-neutral-800 dark:text-neutral-100"
                  />
                  <button
                    type="submit"
                    data-testid="rename-conversation-submit"
                    disabled={savingTitle || !titleDraft.trim()}
                    className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    disabled={savingTitle}
                    onClick={() => setRenaming(false)}
                    className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-200/60 dark:hover:bg-neutral-700/60"
                  >
                    取消
                  </button>
                </form>
              ) : (
                <h2 className="truncate text-lg font-bold text-neutral-900 dark:text-neutral-100">
                  {conversation.title || '未命名会话'}
                </h2>
              )}
              <div className="mt-1 font-mono text-xs text-neutral-400 dark:text-neutral-500">
                ID: {conversation.id}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="rename-conversation-btn"
              onClick={() => {
                setTitleDraft(conversation.title);
                setRenaming(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              <EditIcon className="h-3.5 w-3.5" />
              <span>重命名</span>
            </button>
            <button
              type="button"
              data-testid="export-conversation-btn"
              onClick={() => void onExport()}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
              <span>导出 Markdown</span>
            </button>
            <ConfirmAction
              testId="delete-conversation-btn"
              label="删除"
              icon={<TrashIcon className="h-3.5 w-3.5" />}
              message={`删除会话「${conversation.title || '未命名会话'}」及其全部消息？`}
              onConfirm={onDelete}
            />
          <button
            type="button"
            data-testid="edit-conversation-scope-btn"
            onClick={onOpenScopeDrawer}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 shadow-xs transition hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
            title="修改该会话关联的知识库项目"
          >
            <FolderIcon className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
            <span>编辑知识范围</span>
          </button>
          </div>
        </div>
        {actionError && (
          <div
            role="alert"
            data-testid="conversation-action-error"
            className="mt-3 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            <span>{actionError}</span>
          </div>
        )}
      </div>

      {/* Metadata Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-neutral-200/70 p-4 dark:border-neutral-800">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
              知识项目范围
            </span>
            <span className="rounded-full bg-neutral-100 px-1.5 py-0.2 text-[10px] font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
              {conversation.projectIds.length} 个项目
            </span>
          </div>
          <div className="mt-2">
            {scopedProjectNames.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {scopedProjectNames.map((name, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                  >
                    <FolderIcon className="h-3 w-3" />
                    <span>{name}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span className="text-xs text-amber-600 dark:text-amber-400">
                未关联知识项目（对话已停用）
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-neutral-200/70 p-4 dark:border-neutral-800">
          <div className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
            关联视频
          </div>
          <div className="mt-2 text-xs font-mono text-neutral-700 dark:text-neutral-300">
            {conversation.video ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-neutral-100 px-2 py-0.5 dark:bg-neutral-800">
                <VideoIcon className="h-3.5 w-3.5 text-neutral-500" />
                <span>
                  {conversation.video.tid}:{conversation.video.vid}
                </span>
              </span>
            ) : (
              <span className="text-neutral-500 dark:text-neutral-400">无视频关联 (独立项目会话)</span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-neutral-200/70 p-4 dark:border-neutral-800">
          <div className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
            会话状态
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                conversation.status === 'active' ? 'bg-emerald-500' : 'bg-neutral-400'
              }`}
            />
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              {conversation.status === 'active'
                ? '活跃'
                : conversation.status === 'archived'
                  ? '已归档'
                  : '已删除'}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-neutral-200/70 p-4 dark:border-neutral-800">
          <div className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
            时间记录
          </div>
          <div className="mt-2 space-y-0.5 text-xs text-neutral-600 dark:text-neutral-400">
            <div>创建: {formatDate(conversation.createdAt)}</div>
            <div>最近更新: {formatDate(conversation.updatedAt)}</div>
          </div>
        </div>
      </div>

      {/* Workspace No-Video Chat */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
          项目知识对话
        </h3>
        <WorkspaceConversationChat conversation={conversation} />
      </div>
    </div>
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
