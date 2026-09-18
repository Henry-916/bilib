import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MessageReference } from '@/core/references';
import { searchTranscript } from '@/core/search';
import {
  DEFAULT_SETTINGS,
  send,
  type ChatAttachment,
  type Conversation,
  type ExportSettings,
  type FetchFailure,
  type PromptPreset,
  type Settings,
  type SettingsPatch,
  type SubtitleSettings,
  type Theme,
} from '@/core/messaging';
import {
  activeCueIndex,
  formatTimestamp,
  type Cue,
  type CueAlignment,
  type Transcript,
  type VideoInfo,
  videoKey as makeVideoKey,
} from '@/core/transcript';
import {
  downloadFile,
  exportBilingualToMarkdown,
  exportBilingualToSrt,
  exportBilingualToTxt,
  exportConversationMarkdown,
  exportToJson,
  exportToMarkdown,
  exportToSrt,
  exportToTxt,
  exportToVtt,
} from '@/core/export';
import { useTheme } from '@/ui/useTheme';
import { ConversationDrawer } from './ConversationDrawer';
import { ConversationProjectScopeDrawer } from './ConversationProjectScopeDrawer';
import { ChatMessageBubble } from '@/entrypoints/shared/ChatMessageBubble';
import { ProjectSelectDrawer } from './ProjectSelectDrawer';
import { handleReferenceTimeAction, isCurrentVideoReference, openExternalUrl } from './ReferenceList';
import { useAsr } from './useAsr';
import { useChat, type ChatEntry, type ToolRun } from './useChat';
import { useConversations } from './useConversations';
import { useProjects } from './useProjects';
import { useTranslation } from './useTranslation';
import { useVideoState } from './useVideoState';
import {
  AlertCircleIcon,
  AudioWaveIcon,
  CameraIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  FolderPlusIcon,
  HistoryIcon,
  InfoIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  StopIcon,
  SunIcon,
  SystemIcon,
  WorkspaceIcon,
  XIcon,
} from './icons';

type Tab = 'chat' | 'transcript';
const TAB_LABEL: Record<Tab, string> = { chat: '对话', transcript: '字幕' };
type ChatAction = (chat: ReturnType<typeof useChat>) => void;
type PendingChatAction = {
  action: ChatAction;
  persistence: boolean | null;
  videoKey: string | null;
  sessionId: string | null;
  rebindSession: boolean;
  baselineEntries: number;
  baselineError: string | null;
};
type InFlightChatAction = {
  pending: PendingChatAction;
  sessionId: string;
  observedStreaming: boolean;
};

export function App() {
  const { tabId, state, loading, failure, refresh, fetchTranscript, seek } = useVideoState();
  const asr = useAsr(refresh);
  const [theme, setTheme] = useTheme();
  const [tab, setTab] = useState<Tab>('chat');
  const [autoFetch, setAutoFetch] = useState(false);
  const [asrEnabled, setAsrEnabled] = useState(false);
  const [saveHistory, setSaveHistory] = useState<boolean | null>(null);
  const [quickPrompts, setQuickPrompts] = useState<PromptPreset[]>([]);
  const [subtitleSettings, setSubtitleSettings] = useState<SubtitleSettings>(DEFAULT_SETTINGS.subtitle);
  const [exportSettings, setExportSettings] = useState<ExportSettings>(DEFAULT_SETTINGS.export);
  const [showHistory, setShowHistory] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [showScopeDrawer, setShowScopeDrawer] = useState(false);
  const projects = useProjects(state.video, { mutationActive: showProjects });
  const prevShowProjectsRef = useRef(showProjects);
  useEffect(() => {
    if (showProjects && !prevShowProjectsRef.current) {
      void projects.refresh();
    }
    prevShowProjectsRef.current = showProjects;
  }, [showProjects, projects.refresh]);
  const attempted = useRef<string | null>(null);
  const saveHistoryRef = useRef<boolean | null>(saveHistory);
  const storageSaveHistoryRef = useRef<boolean | undefined>(undefined);
  const liveOverridesRef = useRef<SettingsPatch>({});
  const settingsRevisionRef = useRef(0);
  const pendingChatActionsRef = useRef<PendingChatAction[]>([]);
  const flushingActionsRef = useRef(false);
  const inFlightChatActionRef = useRef<InFlightChatAction | null>(null);
  const [queuedActionVersion, setQueuedActionVersion] = useState(0);
  // Failures that belong to the dispatch queue rather than to a chat turn, so
  // they have nowhere to go in `chat.error`.
  const [queueError, setQueueError] = useState<string | null>(null);

  saveHistoryRef.current = saveHistory;

  useEffect(() => {
    let active = true;
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>) => {
      const nextSettings = changes.settings?.newValue as Partial<Settings> | undefined;
      if (!nextSettings) return;

      settingsRevisionRef.current += 1;

      if (typeof nextSettings.autoFetchOnLoad === 'boolean') {
        liveOverridesRef.current.autoFetchOnLoad = nextSettings.autoFetchOnLoad;
        setAutoFetch(nextSettings.autoFetchOnLoad);
      }

      if (typeof nextSettings.asr?.enabled === 'boolean') {
        liveOverridesRef.current.asr = {
          ...liveOverridesRef.current.asr,
          enabled: nextSettings.asr.enabled,
        };
        setAsrEnabled(nextSettings.asr.enabled);
      }

      const nextSaveHistory = nextSettings.chat?.saveHistory;
      if (typeof nextSaveHistory === 'boolean') {
        storageSaveHistoryRef.current = nextSaveHistory;
        saveHistoryRef.current = nextSaveHistory;
        liveOverridesRef.current.chat = {
          ...liveOverridesRef.current.chat,
          saveHistory: nextSaveHistory,
        };
        setSaveHistory(nextSaveHistory);
      }

      if (Array.isArray(nextSettings.quickPrompts)) {
        liveOverridesRef.current.quickPrompts = nextSettings.quickPrompts;
        setQuickPrompts(nextSettings.quickPrompts);
      }

      if (nextSettings.subtitle) {
        liveOverridesRef.current.subtitle = {
          ...liveOverridesRef.current.subtitle,
          ...nextSettings.subtitle,
        };
        setSubtitleSettings((prev) => ({ ...prev, ...nextSettings.subtitle }));
      }

      if (nextSettings.export) {
        liveOverridesRef.current.export = {
          ...liveOverridesRef.current.export,
          ...nextSettings.export,
        };
        setExportSettings((prev) => ({ ...prev, ...nextSettings.export }));
      }
    };

    chrome.storage.local.onChanged.addListener(onStorage);
    void send({ type: 'GET_SETTINGS' })
      .then((settings: Settings) => {
        if (!active) return;
        const overrides = liveOverridesRef.current;

        if (typeof overrides.autoFetchOnLoad === 'boolean') {
          setAutoFetch(overrides.autoFetchOnLoad);
        } else {
          setAutoFetch(settings.autoFetchOnLoad);
        }

        if (typeof overrides.asr?.enabled === 'boolean') {
          setAsrEnabled(overrides.asr.enabled);
        } else {
          setAsrEnabled(settings.asr.enabled);
        }

        if (storageSaveHistoryRef.current === undefined) {
          setSaveHistory(settings.chat.saveHistory);
        }

        if (Array.isArray(overrides.quickPrompts)) {
          setQuickPrompts(overrides.quickPrompts);
        } else {
          setQuickPrompts(settings.quickPrompts ?? []);
        }

        if (settings.subtitle || overrides.subtitle) {
          setSubtitleSettings({
            ...DEFAULT_SETTINGS.subtitle,
            ...(settings.subtitle ?? {}),
            ...(overrides.subtitle ?? {}),
          });
        }

        if (settings.export || overrides.export) {
          setExportSettings({
            ...DEFAULT_SETTINGS.export,
            ...(settings.export ?? {}),
            ...(overrides.export ?? {}),
          });
        }
      })
      .catch((error: unknown) => {
        if (active) console.error('[vsub] failed to load side panel settings', error);
      });

    return () => {
      active = false;
      chrome.storage.local.onChanged.removeListener(onStorage);
    };
  }, []);

  const conversations = useConversations(
    state.video,
    saveHistory == null ? undefined : { saveHistory },
  );
  // Keep this call exactly once. Temporary conversation ids are valid chat
  // session ids and allow useChat/background to retain in-memory history.
  const chat = useChat(conversations.activeId, tabId);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const activeConversationIdRef = useRef(conversations.activeId);
  activeConversationIdRef.current = conversations.activeId;
  const videoKey = state.video ? makeVideoKey(state.video) : null;
  const videoKeyRef = useRef<string | null>(videoKey);
  videoKeyRef.current = videoKey;
  const previousVideoKeyRef = useRef(videoKey);
  if (previousVideoKeyRef.current !== videoKey) {
    previousVideoKeyRef.current = videoKey;
    pendingChatActionsRef.current = pendingChatActionsRef.current.filter(
      (pending) => pending.videoKey === videoKey,
    );
    inFlightChatActionRef.current = null;
  }

  const queueChatAction = useCallback(
    (action: ChatAction) => {
      setQueueError(null);
      pendingChatActionsRef.current.push({
        action,
        persistence: saveHistoryRef.current,
        videoKey: videoKeyRef.current,
        sessionId: activeConversationIdRef.current,
        rebindSession: false,
        baselineEntries: chatRef.current.entries.length,
        baselineError: chatRef.current.error,
      });
      setQueuedActionVersion((version) => version + 1);
    },
    [],
  );

  const flushChatActions = useCallback(async () => {
    if (flushingActionsRef.current || pendingChatActionsRef.current.length === 0) return;
    flushingActionsRef.current = true;

    const flush = async () => {
      while (pendingChatActionsRef.current.length > 0) {
        if (inFlightChatActionRef.current) return;
        const pending = pendingChatActionsRef.current[0]!;
        if (videoKeyRef.current !== pending.videoKey) {
          pendingChatActionsRef.current.shift();
          continue;
        }
        if (saveHistoryRef.current !== pending.persistence) {
          pending.persistence = saveHistoryRef.current;
          pending.sessionId = activeConversationIdRef.current;
          pending.rebindSession = true;
        } else if (
          pending.sessionId !== null &&
          activeConversationIdRef.current !== pending.sessionId &&
          !pending.rebindSession
        ) {
          pendingChatActionsRef.current.shift();
          continue;
        }
        let session: Awaited<ReturnType<typeof conversations.ensureActive>>;
        try {
          session = await conversations.ensureActive();
        } catch (error) {
          // The worker can be asleep. Dropping the action here is better than
          // leaving it at the head of the queue where it blocks everything
          // behind it with no way for the user to find out.
          pendingChatActionsRef.current.shift();
          setQueueError(
            `会话准备失败：${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }

        if (!session) {
          // With history on, a durable conversation is keyed to a video. On a
          // page where none was detected there is nothing to key it to, and
          // this used to park the action in the queue forever in total
          // silence — the input box cleared and nothing else happened.
          if (saveHistoryRef.current === true && videoKeyRef.current == null) {
            pendingChatActionsRef.current.shift();
            setQueueError('这个页面上没有检测到视频，暂时无法开始对话。');
            continue;
          }
          return;
        }

        if ((videoKeyRef.current == null || tabId == null) && (session.projectIds?.length ?? 0) === 0) {
          pendingChatActionsRef.current.shift();
          setQueueError('没有可用的上下文：这个标签页没有视频，该会话也没有任何关联项目。');
          continue;
        }
        if (videoKeyRef.current !== pending.videoKey) {
          pendingChatActionsRef.current.shift();
          continue;
        }
        if (saveHistoryRef.current !== pending.persistence) {
          // The action itself is still valid; only its persistence mode is
          // stale. Rebind it to the current mode and retry the same FIFO head.
          pending.persistence = saveHistoryRef.current;
          pending.sessionId = activeConversationIdRef.current;
          pending.rebindSession = true;
          continue;
        }
        if (
          pending.sessionId !== null &&
          activeConversationIdRef.current !== pending.sessionId &&
          !pending.rebindSession
        ) {
          pendingChatActionsRef.current.shift();
          continue;
        }
        // Both activeId and ready are reactive. Returning here preserves the
        // FIFO head; the effect runs again when the selected session finishes
        // GET_CONVERSATION_MESSAGES instead of polling or dropping the action.
        if (activeConversationIdRef.current !== session.id || !chatRef.current.ready) return;
        if (chatRef.current.streaming) return;
        if (pending.rebindSession || pending.sessionId === null) {
          pending.sessionId = session.id;
          pending.rebindSession = false;
        }
        pending.baselineEntries = chatRef.current.entries.length;
        pending.baselineError = chatRef.current.error;
        inFlightChatActionRef.current = { pending, sessionId: session.id, observedStreaming: false };
        pending.action(chatRef.current);
        return;
      }
    };
    try {
      await flush();
    } finally {
      flushingActionsRef.current = false;
    }
  }, [conversations.ensureActive, chat.ready]);

  useEffect(() => {
    const inFlight = inFlightChatActionRef.current;
    if (inFlight) {
      if (
        videoKeyRef.current !== inFlight.pending.videoKey ||
        activeConversationIdRef.current !== inFlight.sessionId
      ) {
        if (pendingChatActionsRef.current[0] === inFlight.pending) pendingChatActionsRef.current.shift();
        inFlightChatActionRef.current = null;
        setQueuedActionVersion((version) => version + 1);
      } else {
        if (chat.streaming) inFlight.observedStreaming = true;
        const accepted =
          chat.streaming ||
          chat.entries.length > inFlight.pending.baselineEntries ||
          chat.error !== inFlight.pending.baselineError;
        if (accepted && !chat.streaming || inFlight.observedStreaming && !chat.streaming) {
          if (pendingChatActionsRef.current[0] === inFlight.pending) pendingChatActionsRef.current.shift();
          inFlightChatActionRef.current = null;
          setQueuedActionVersion((version) => version + 1);
        }
      }
    }
    void flushChatActions();
  }, [
    flushChatActions,
    conversations.activeId,
    chat.ready,
    chat.streaming,
    chat.entries.length,
    chat.error,
    queuedActionVersion,
    saveHistory,
    videoKey,
  ]);

  const hasVideo = state.video != null;

  const isProjectScoped =
    saveHistory === true &&
    conversations.activeConversation != null &&
    Array.isArray(conversations.activeConversation.projectIds) &&
    conversations.activeConversation.projectIds.length > 0;

  const conversationProjectIds = conversations.activeConversation?.projectIds;
  const hasScopeProjectIds = Array.isArray(conversationProjectIds) && conversationProjectIds.length > 0;

  const isScopeProjectsPending =
    hasScopeProjectIds &&
    projects.loadingProjects &&
    conversationProjectIds.some((id) => !projects.projects.some((p) => p.id === id));

  const resolvedScopeProjects = useMemo(() => {
    if (!hasScopeProjectIds) return [];
    const projectMap = new Map(projects.projects.map((p) => [p.id, p]));
    return conversationProjectIds.map((id) => {
      const proj = projectMap.get(id);
      return {
        id,
        name: proj ? proj.name : '已移除项目',
      };
    });
  }, [conversationProjectIds, hasScopeProjectIds, projects.projects]);

  const sendChat = useCallback(
    (text: string, attachments?: ChatAttachment[]) => {
      if (hasVideo && tabId != null) {
        void queueChatAction((currentChat) => currentChat.send(tabId, text, attachments));
      } else if (
        saveHistoryRef.current === true &&
        conversations.activeConversation &&
        conversations.activeConversation.projectIds.length > 0 &&
        (!attachments || attachments.length === 0)
      ) {
        void queueChatAction((currentChat) => currentChat.send(undefined, text));
      }
    },
    [conversations.activeConversation, hasVideo, queueChatAction, tabId],
  );

  const summarizeChat = useCallback(() => {
    if (!hasVideo || tabId == null) return;
    void queueChatAction((currentChat) => currentChat.summarize(tabId));
  }, [hasVideo, queueChatAction, tabId]);

  useEffect(() => {
    // Do not mark a video attempted until a usable tab id exists. A failure
    // also stops this effect, allowing the user to retry explicitly.
    if (!autoFetch || !videoKey || tabId == null || state.transcript || loading || failure) return;
    const attemptKey = `${tabId}:${videoKey}`;
    if (attempted.current === attemptKey) return;
    attempted.current = attemptKey;
    void fetchTranscript();
  }, [autoFetch, failure, fetchTranscript, loading, state.transcript, tabId, videoKey]);

  const handleAskSelection = (text: string) => {
    if (!hasVideo || tabId == null) return;
    setTab('chat');
    sendChat(`请结合视频上下文，解释这段字幕内容：\n"${text}"`);
  };

  const handleReferenceTime = useCallback(
    (reference: MessageReference) => {
      handleReferenceTimeAction(reference, { currentVideo: state.video, onSeek: seek });
    },
    [seek, state.video],
  );

  const openWorkspaceInFlightRef = useRef<Promise<void> | null>(null);

  const handleOpenWorkspace = useCallback(() => {
    if (openWorkspaceInFlightRef.current) {
      return;
    }

    const activateTab = async (tab: chrome.tabs.Tab, workspaceUrl: string) => {
      if (typeof tab.id !== 'number') return;
      const updateProps: chrome.tabs.UpdateProperties = { active: true };
      if (tab.url !== workspaceUrl) {
        updateProps.url = workspaceUrl;
      }
      await chrome.tabs.update(tab.id, updateProps);
      if (typeof tab.windowId === 'number') {
        try {
          await chrome.windows.update(tab.windowId, { focused: true });
        } catch {
          // Focus failure across windows is non-fatal once tab is activated
        }
      }
    };

    const runOpenWorkspace = async () => {
      const workspaceUrl = chrome.runtime.getURL('workspace.html');
      let tabs: chrome.tabs.Tab[] = [];
      try {
        tabs = await chrome.tabs.query({ url: workspaceUrl + '*' });
      } catch {
        return;
      }

      const firstTab = tabs[0];
      if (firstTab && typeof firstTab.id === 'number') {
        try {
          await activateTab(firstTab, workspaceUrl);
          return;
        } catch {
          // Tab may have been closed or invalid right before update.
          // Bounded recovery: query again to see if another workspace tab exists or create a new one.
          let retryTabs: chrome.tabs.Tab[] = [];
          try {
            retryTabs = await chrome.tabs.query({ url: workspaceUrl + '*' });
          } catch {
            return;
          }

          const retryFirstTab = retryTabs[0];
          if (retryFirstTab && typeof retryFirstTab.id === 'number') {
            try {
              await activateTab(retryFirstTab, workspaceUrl);
              return;
            } catch {
              // Bounded: do not loop infinitely
            }
          }

          try {
            await chrome.tabs.create({ url: workspaceUrl });
          } catch {
            // Defense against rejection
          }
          return;
        }
      }

      try {
        await chrome.tabs.create({ url: workspaceUrl });
      } catch {
        // Defense against rejection
      }
    };

    const promise = runOpenWorkspace()
      .catch(() => {
        // Suppress unexpected rejections
      })
      .finally(() => {
        if (openWorkspaceInFlightRef.current === promise) {
          openWorkspaceInFlightRef.current = null;
        }
      });

    openWorkspaceInFlightRef.current = promise;
  }, []);

  return (
    <div className="relative flex h-screen flex-col bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <header className="border-b border-neutral-200/80 px-3 py-2 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2">
          <div
            className="truncate text-xs font-medium text-neutral-800 dark:text-neutral-200"
            title={state.video?.title ?? '此标签页没有视频'}
          >
            {state.video?.title ?? '此标签页没有视频'}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <ThemeToggle theme={theme} onChange={setTheme} />
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="打开 Workspace"
              aria-label="打开 Workspace"
              data-testid="open-workspace-btn"
              onClick={handleOpenWorkspace}
            >
              <WorkspaceIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="打开设置"
              aria-label="打开设置"
              onClick={() => void chrome.runtime.openOptionsPage()}
            >
              <SettingsIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {hasVideo && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs" data-testid="current-video-projects">
            <span className="text-[11px] text-neutral-400 dark:text-neutral-500">所属项目:</span>
            {projects.loadingMemberships ||
            (projects.loadingProjects &&
              projects.memberProjectIds.size > 0 &&
              Array.from(projects.memberProjectIds).some((id) => !projects.projects.some((p) => p.id === id))) ? (
              <span
                data-testid="video-projects-loading"
                className="text-[11px] text-neutral-400 dark:text-neutral-500"
              >
                项目加载中…
              </span>
            ) : projects.memberProjectIds.size === 0 ? (
              <span
                data-testid="video-projects-unjoined"
                className="text-[11px] text-neutral-400 dark:text-neutral-500"
              >
                未加入项目
              </span>
            ) : (
              Array.from(projects.memberProjectIds).map((id) => {
                const proj = projects.projects.find((p) => p.id === id);
                const name = proj ? proj.name : '已移除项目';
                return (
                  <span
                    key={id}
                    data-testid="video-project-chip"
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                    title={name}
                  >
                    <FolderIcon className="h-2.5 w-2.5 shrink-0 opacity-60" />
                    <span className="truncate max-w-[120px]">{name}</span>
                  </span>
                );
              })
            )}
          </div>
        )}

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
          <span className="truncate">
            {state.transcript
              ? `${state.transcript.cues.length} 行 · ${state.transcript.lang}`
              : '暂无字幕'}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              onClick={() => setShowProjects(true)}
              disabled={!hasVideo}
              title={hasVideo ? '将当前视频加入项目' : '当前标签页没有检测到视频'}
              aria-label="加入项目"
            >
              <FolderPlusIcon className="h-3 w-3 text-neutral-500 dark:text-neutral-400" />
              <span>加入项目</span>
              {projects.memberProjectIds.size > 0 && (
                <span className="rounded-full bg-blue-100 px-1.5 py-0.2 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  {projects.memberProjectIds.size}
                </span>
              )}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-200 disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              onClick={() => void fetchTranscript(state.transcript != null)}
              disabled={!hasVideo || loading}
              title={state.transcript ? '重新从当前视频抓取字幕' : '抓取当前视频字幕'}
            >
              <RefreshIcon className={`h-3 w-3 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              <span>{loading ? '加载中…' : state.transcript ? '重新抓取' : '抓取字幕'}</span>
            </button>
            {asrEnabled && (
              <button
                type="button"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
                  asr.running
                    ? 'bg-red-50 text-red-700 hover:bg-red-100 dark:bg-red-950/60 dark:text-red-300'
                    : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700'
                }`}
                onClick={() => (asr.running ? asr.stop() : tabId != null && asr.start(tabId))}
                disabled={!hasVideo || tabId == null}
                title="没有字幕的视频，用语音识别转一份出来"
              >
                <AudioWaveIcon
                  className={`h-3 w-3 ${asr.running ? 'animate-pulse text-red-500 motion-reduce:animate-none' : ''}`}
                />
                <span>{asr.armed ? '取消等待' : asr.running ? '停止识别' : '语音识别'}</span>
              </button>
            )}
          </div>
        </div>

        {asr.error && <Note kind="error">{asr.error}</Note>}
        {asr.stage && <Note kind="info">{asr.stage}</Note>}
        {failure ? (
          <Note kind="error">{FAILURE_MESSAGE[failure]}</Note>
        ) : (
          state.video?.needLoginSubtitle &&
          !state.transcript && <Note kind="warning">上次抓这个视频的字幕时需要登录 B 站。</Note>
        )}
      </header>

      <nav className="p-2">
        <div className="flex rounded-lg bg-neutral-100 p-0.5 dark:bg-neutral-800/80" role="tablist">
          {(['chat', 'transcript'] as const).map((name) => {
            const active = tab === name;
            return (
              <button
                type="button"
                key={name}
                role="tab"
                aria-selected={active}
                className={`flex-1 rounded-md py-1 text-xs font-medium transition-all ${
                  active
                    ? 'bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                }`}
                onClick={() => setTab(name)}
              >
                {TAB_LABEL[name]}
              </button>
            );
          })}
        </div>
      </nav>

      {tab === 'chat' && (
        <div className="flex items-center justify-between gap-2 border-b border-neutral-200/80 px-3 py-1.5 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => setShowHistory(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-neutral-700 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            title="历史会话"
            aria-label="历史会话"
          >
            <HistoryIcon className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            <span className="font-medium">历史会话</span>
          </button>
          {conversations.activeConversation?.title ? (
            <span
              className="min-w-0 flex-1 truncate px-1 text-xs text-neutral-500 dark:text-neutral-400"
              title={conversations.activeConversation.title}
            >
              {conversations.activeConversation.title}
            </span>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setShowScopeDrawer(true)}
              disabled={Boolean(conversations.loading) || saveHistory === false || !conversations.activeConversation}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition ${
                conversations.loading || saveHistory === false || !conversations.activeConversation
                  ? 'cursor-not-allowed opacity-40 text-neutral-400 dark:text-neutral-500'
                  : 'text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800'
              }`}
              title={
                conversations.loading
                  ? '会话加载中…'
                  : saveHistory === false
                    ? '临时会话不保存知识范围（仅在开启保存历史记录时生效）'
                    : !conversations.activeConversation
                      ? '当前无活跃会话'
                      : '知识范围'
              }
              aria-label="知识范围"
            >
              <FolderIcon className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="font-medium">知识范围</span>
            </button>
            <button
              type="button"
              disabled={chat.entries.length === 0}
              onClick={() => {
                if (chat.entries.length === 0) return;
                const title = conversations.activeConversation?.title || '会话记录';
                const safeTitle = title.replace(/[/\\?%*:|"<>]/g, '_');
                const markdown = exportConversationMarkdown(
                  { title, createdAt: conversations.activeConversation?.createdAt },
                  chat.entries.map((entry) => ({ role: entry.role, content: entry.text })),
                );
                downloadFile(markdown, `${safeTitle}.md`, 'text/markdown;charset=utf-8');
              }}
              className="inline-flex items-center rounded-md px-1.5 py-1 text-xs text-neutral-500 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-30 dark:text-neutral-400 dark:hover:bg-neutral-800"
              title="导出会话记录 (Markdown)"
              aria-label="导出会话记录 (Markdown)"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setQueueError(null);
                void conversations.create().catch((error: unknown) => {
                  setQueueError(error instanceof Error ? error.message : String(error));
                });
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
              title="新建会话"
              aria-label="新建会话"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>新会话</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'chat' && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-b border-neutral-100 bg-neutral-50/60 px-3 py-1 text-xs text-neutral-500 dark:border-neutral-800/60 dark:bg-neutral-900/40 dark:text-neutral-400"
          data-testid="chat-context-area"
        >
          <span className="text-[11px] text-neutral-400 dark:text-neutral-500">上下文:</span>
          {hasVideo && (
            <span
              data-testid="chat-context-video"
              className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
              title={state.video?.title ?? '当前视频'}
            >
              <span>当前视频</span>
            </span>
          )}
          {isScopeProjectsPending ? (
            <span
              data-testid="chat-context-scope-loading"
              className="text-[11px] text-neutral-400 dark:text-neutral-500"
            >
              项目加载中…
            </span>
          ) : resolvedScopeProjects.length > 0 ? (
            resolvedScopeProjects.map((p) => (
              <span
                key={p.id}
                data-testid="chat-context-project-chip"
                className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                title={p.name}
              >
                <FolderIcon className="h-2.5 w-2.5 shrink-0 opacity-60" />
                <span className="truncate max-w-[120px]">{p.name}</span>
              </span>
            ))
          ) : !hasVideo ? (
            <span data-testid="chat-context-empty" className="text-[11px] text-neutral-400 dark:text-neutral-500">
              无上下文
            </span>
          ) : null}
        </div>
      )}

      {tab === 'chat' ? (
        <ChatPane
          chat={chat}
          tabId={tabId}
          hasVideo={hasVideo}
          currentVideo={state.video}
          isProjectScoped={isProjectScoped}
          onSeek={seek}
          onReferenceTime={handleReferenceTime}
          hasTranscript={state.transcript != null}
          quickPrompts={quickPrompts}
          onSend={sendChat}
          onSummarize={summarizeChat}
          queueError={queueError}
          onDismissQueueError={() => setQueueError(null)}
        />
      ) : (
        <TranscriptPane
          video={state.video}
          title={state.video?.title}
          primaryLang={state.transcript?.lang}
          cues={state.transcript?.cues ?? asr.cues}
          transcript={state.transcript}
          currentMs={state.currentMs}
          onSeek={seek}
          onAskSelection={hasVideo && tabId != null ? handleAskSelection : undefined}
          subtitleSettings={subtitleSettings}
          exportSettings={exportSettings}
          memberProjectIds={projects.memberProjectIds}
          loadingMemberships={projects.loadingMemberships}
          onOpenProjectSelect={() => setShowProjects(true)}
        />
      )}

      <ConversationDrawer
        isOpen={showHistory}
        onClose={() => setShowHistory(false)}
        convs={conversations}
      />
      <ProjectSelectDrawer
        isOpen={showProjects}
        onClose={() => setShowProjects(false)}
        video={state.video}
        projectState={projects}
      />
      <ConversationProjectScopeDrawer
        isOpen={showScopeDrawer}
        onClose={() => setShowScopeDrawer(false)}
        activeConversation={conversations.activeConversation}
        saveHistory={conversations.saveHistory ?? saveHistory}
        setProjectIds={conversations.setProjectIds}
      />
    </div>
  );
}

const THEME_CYCLE: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (next: Theme) => void }) {
  return (
    <button
      type="button"
      className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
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

const FAILURE_MESSAGE: Record<FetchFailure, string> = {
  'no-video': '这个页面上没找到正在播放的视频。',
  'no-subtitles': '这个视频没有可用的字幕。',
  'login-required': '请在这个浏览器里登录 B 站 —— 字幕只发给已登录的用户。',
  'unsupported-site': '暂不支持这个网站。',
  'network-error': '抓取字幕失败，详情看 service worker 的控制台。',
};

type NoteKind = 'error' | 'warning' | 'info';

function Note({ children, kind = 'info' }: { children: ReactNode; kind?: NoteKind }) {
  const styles: Record<NoteKind, { container: string; icon: ReactNode }> = {
    error: {
      container:
        'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300',
      icon: <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-red-500 dark:text-red-400" />,
    },
    warning: {
      container:
        'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300',
      icon: <InfoIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />,
    },
    info: {
      container:
        'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300',
      icon: <InfoIcon className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />,
    },
  };
  const style = styles[kind];
  return (
    <div className={`mt-1.5 flex items-start gap-1.5 rounded-md border px-2 py-1 text-xs ${style.container}`}>
      {style.icon}
      <span className="flex-1 break-words leading-tight">{children}</span>
    </div>
  );
}

/* ----------------------------------------------------------------- chat */

function ChatPane({
  chat,
  tabId,
  hasVideo,
  currentVideo,
  isProjectScoped,
  onSeek,
  onReferenceTime,
  hasTranscript,
  quickPrompts,
  onSend,
  onSummarize,
  queueError,
  onDismissQueueError,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
  hasVideo: boolean;
  currentVideo?: VideoInfo | null;
  isProjectScoped: boolean;
  onSeek: (ms: number) => void;
  onReferenceTime?: (reference: MessageReference) => void;
  hasTranscript: boolean;
  quickPrompts: PromptPreset[];
  onSend: (text: string, attachments?: ChatAttachment[]) => void;
  onSummarize: () => void;
  /** A message that never reached a chat turn, so `chat.error` cannot carry it. */
  queueError: string | null;
  onDismissQueueError: () => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const enabledPrompts = useMemo(
    () =>
      quickPrompts
        .filter((prompt) => prompt.enabled)
        .slice()
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [quickPrompts],
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.entries]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {chat.entries.length === 0 && (
          <div className="space-y-3 p-2 text-neutral-500 dark:text-neutral-400">
            <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/70 p-4 text-center dark:border-neutral-800 dark:bg-neutral-800/40">
              <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                {hasVideo ? '关于这个视频，问点什么。' : isProjectScoped ? '关于已关联项目，问点什么。' : '未检测到视频'}
              </p>
              <p className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
                {hasVideo
                  ? '从下方输入问题，或选择快捷提示词开始对话'
                  : isProjectScoped
                    ? '从下方输入问题，开始与项目知识对话'
                    : '请在当前标签页打开支持的视频'}
              </p>
            </div>
          </div>
        )}

        {chat.entries.map((entry, index) => (
          <ChatMessageBubble
            key={`${entry.role}-${index}`}
            entry={entry as ChatEntry & { references?: MessageReference[] }}
            onSeek={onSeek}
            onConfirm={chat.answerConfirm}
            onReferenceTime={onReferenceTime}
            currentVideo={currentVideo}
          />
        ))}

        {chat.error && (
          <div
            role="alert"
            className="flex items-start justify-between gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <div className="flex min-w-0 flex-1 items-start gap-1.5">
              <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
              <span className="break-words">{chat.error}</span>
            </div>
            {chat.restorationError && chat.reload && (
              <button
                type="button"
                onClick={() => chat.reload?.()}
                className="ml-1 inline-flex shrink-0 items-center gap-1 rounded border border-red-300 bg-white px-2 py-0.5 text-[11px] font-medium text-red-700 shadow-xs transition hover:bg-red-100 hover:text-red-900 dark:border-red-800 dark:bg-red-900/40 dark:text-red-200 dark:hover:bg-red-900/60"
                aria-label="重试加载历史"
                title="重新加载会话历史"
              >
                <RefreshIcon className="h-3 w-3" />
                <span>重试</span>
              </button>
            )}
          </div>
        )}

        {queueError && (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span className="min-w-0 flex-1 break-words">{queueError}</span>
            <button
              type="button"
              onClick={onDismissQueueError}
              className="shrink-0 text-amber-500"
              aria-label="关闭提示"
            >
              ×
            </button>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <ChatInput
        chat={chat}
        tabId={tabId}
        hasVideo={hasVideo}
        isProjectScoped={isProjectScoped}
        quickPrompts={enabledPrompts}
        onSend={onSend}
        onSummarize={onSummarize}
      />
    </div>
  );
}

function isPromptDisabled(
  prompt: PromptPreset,
  hasVideo: boolean,
  tabId: number | null,
  isProjectScoped: boolean,
) {
  if (hasVideo && tabId != null) return false;
  if (prompt.id === 'preset-summary' || prompt.scope === 'video' || prompt.scope === 'selection') {
    return true;
  }
  return !isProjectScoped;
}

function runPrompt(
  chat: ReturnType<typeof useChat>,
  hasVideo: boolean,
  tabId: number | null,
  prompt: PromptPreset,
  onSend: (text: string, attachments?: ChatAttachment[]) => void,
  onSummarize: () => void,
  isProjectScoped: boolean,
) {
  if (prompt.id === 'preset-summary') {
    if (hasVideo && tabId != null) onSummarize();
    return;
  }
  if (prompt.scope === 'video' || prompt.scope === 'selection') {
    if (hasVideo && tabId != null) onSend(prompt.prompt);
    return;
  }
  if ((hasVideo && tabId != null) || isProjectScoped) {
    onSend(prompt.prompt);
  }
}

function ChatInput({
  chat,
  tabId,
  hasVideo,
  isProjectScoped,
  quickPrompts,
  onSend,
  onSummarize,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
  hasVideo: boolean;
  isProjectScoped: boolean;
  quickPrompts: PromptPreset[];
  onSend: (text: string, attachments?: ChatAttachment[]) => void;
  onSummarize: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const captureFrame = async () => {
    if (!hasVideo || tabId == null || capturing) return;
    setCapturing(true);
    setCaptureError(null);
    try {
      let result = await send({ type: 'CAPTURE_FRAME', tabId });

      // The video frame could not be read. The fallback photographs the whole
      // visible tab, so it needs a yes before that leaves the machine.
      if (!result.ok && result.needsPageShot) {
        const consented = window.confirm(
          `${result.error}\n\n可以改为截取整个标签页的可见区域，但那会包含页面上的其它内容，` +
            '并一起发送给你配置的模型。要继续吗？',
        );
        if (!consented) {
          setCaptureError('已取消截图。');
          return;
        }
        result = await send({ type: 'CAPTURE_FRAME', tabId, allowPageShot: true });
      }

      if (result.ok) setAttachment({ type: 'image', dataUrl: result.dataUrl });
      else setCaptureError(`截图失败：${result.error}`);
    } catch (error) {
      // Previously only logged, which left the button looking like it did
      // nothing at all.
      setCaptureError(`截图失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCapturing(false);
    }
  };

  const submit = () => {
    const text = draft.trim();
    if (chat.streaming) return;
    if (hasVideo && tabId != null) {
      if (!text && !attachment) return;
      onSend(text || '请根据画面内容进行分析。', attachment ? [attachment] : undefined);
      setDraft('');
      setAttachment(null);
    } else if (isProjectScoped && text) {
      onSend(text);
      setDraft('');
      setAttachment(null);
    }
  };

  const canSubmit =
    !chat.streaming &&
    (hasVideo && tabId != null
      ? draft.trim().length > 0 || attachment != null
      : isProjectScoped && draft.trim().length > 0 && attachment == null);

  return (
    <div className="border-t border-neutral-200/80 p-2 dark:border-neutral-800">
      <div className="relative rounded-2xl border border-neutral-200 bg-neutral-50/90 p-2 transition-all focus-within:border-blue-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-neutral-700/60 dark:bg-neutral-800/60 dark:focus-within:border-blue-500 dark:focus-within:bg-neutral-800">
        {quickPrompts.length > 0 && !chat.streaming && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            {quickPrompts.map((prompt) => (
              <button
                type="button"
                key={prompt.id}
                className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"
                disabled={isPromptDisabled(prompt, hasVideo, tabId, isProjectScoped)}
                onClick={() => runPrompt(chat, hasVideo, tabId, prompt, onSend, onSummarize, isProjectScoped)}
              >
                {prompt.name}
              </button>
            ))}
          </div>
        )}
        {captureError && (
          <div
            role="alert"
            className="mb-1.5 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <span className="min-w-0 flex-1 break-words">{captureError}</span>
            <button
              type="button"
              onClick={() => setCaptureError(null)}
              className="shrink-0 text-amber-500"
              aria-label="关闭提示"
            >
              ×
            </button>
          </div>
        )}
        {attachment && (
          <div className="relative mb-1.5 inline-block">
            <img
              src={attachment.dataUrl}
              alt="视频画面截图"
              className="h-16 max-w-[120px] rounded-lg border border-neutral-200 object-cover dark:border-neutral-700"
            />
            <button
              type="button"
              onClick={() => setAttachment(null)}
              className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-neutral-800 text-[10px] text-white"
              title="移除截图"
            >
              ×
            </button>
          </div>
        )}
        <textarea
          className="w-full resize-none bg-transparent pr-8 text-xs leading-relaxed text-neutral-800 placeholder:text-neutral-400 outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
          rows={2}
          value={draft}
          placeholder={
            hasVideo
              ? '问点关于这个视频的，或截屏提问…'
              : isProjectScoped
                ? '向项目知识提问…'
                : '问点关于这个视频的，或截屏提问…'
          }
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
              Enter 发送 · Shift+Enter 换行
            </span>
            <button
              type="button"
              onClick={() => void captureFrame()}
              disabled={!hasVideo || tabId == null || capturing}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 disabled:opacity-40"
              title="截取当前播放的视频帧画面"
            >
              <CameraIcon className={`h-3 w-3 ${capturing ? 'animate-pulse text-blue-500' : ''}`} />
              <span>{capturing ? '截图中…' : '截图'}</span>
            </button>
          </div>
          {chat.streaming ? (
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-neutral-800 text-white transition-transform hover:bg-neutral-900 dark:bg-neutral-200 dark:text-neutral-900"
              onClick={chat.abort}
              aria-label="停止"
              title="停止"
            >
              <StopIcon className="h-2.5 w-2.5" />
            </button>
          ) : (
            <button
              type="button"
              className={`flex h-6 w-6 items-center justify-center rounded-full transition-all ${
                canSubmit
                  ? 'bg-blue-600 text-white shadow-sm hover:bg-blue-500'
                  : 'cursor-not-allowed bg-neutral-200 text-neutral-400 dark:bg-neutral-700 dark:text-neutral-500'
              }`}
              onClick={submit}
              disabled={!canSubmit}
              aria-label="发送"
              title="发送"
            >
              <SendIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- transcript */

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2">
      <span className="relative inline-flex items-center">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <span className="h-4 w-7 rounded-full bg-neutral-300 transition-colors peer-checked:bg-blue-600 dark:bg-neutral-700 dark:peer-checked:bg-blue-500" />
        <span className="absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white transition-transform peer-checked:translate-x-3 dark:bg-neutral-100" />
      </span>
      <span className="text-xs text-neutral-600 dark:text-neutral-400">{label}</span>
    </label>
  );
}

type TranscriptExportFormat = 'srt' | 'vtt' | 'txt' | 'md' | 'json' | 'bi-srt' | 'bi-md' | 'bi-txt';

const DEFAULT_FORMAT_MAP: Record<
  ExportSettings['defaultFormat'],
  { format: TranscriptExportFormat; label: string; ext: string }
> = {
  markdown: { format: 'md', label: 'Markdown', ext: 'MD' },
  srt: { format: 'srt', label: 'SRT', ext: 'SRT' },
  vtt: { format: 'vtt', label: 'WebVTT', ext: 'VTT' },
  txt: { format: 'txt', label: '纯文本', ext: 'TXT' },
  json: { format: 'json', label: 'JSON', ext: 'JSON' },
};

const FONT_SIZE_STYLES = {
  sm: {
    timestamp: 'text-xs',
    cueText: 'text-xs',
    translatedSecondary: 'text-[11px]',
  },
  base: {
    timestamp: 'text-xs',
    cueText: 'text-sm',
    translatedSecondary: 'text-xs',
  },
  lg: {
    timestamp: 'text-sm',
    cueText: 'text-base',
    translatedSecondary: 'text-sm',
  },
} as const;

const TARGET_LANG_NAMES: Record<string, string> = {
  'zh-CN': '中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

function getTargetLangLabel(code: string): string {
  return TARGET_LANG_NAMES[code] || code;
}

function ExportTranscriptMenu({
  title,
  video,
  transcript,
  cues,
  alignments,
  primaryLang,
  targetLang = 'zh-CN',
  defaultFormat = 'markdown',
  includeTimestamps = true,
}: {
  title?: string;
  video?: VideoInfo | null;
  transcript?: Transcript | null;
  cues: Cue[];
  alignments: CueAlignment[];
  primaryLang?: string;
  targetLang?: string;
  defaultFormat?: ExportSettings['defaultFormat'];
  includeTimestamps?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const safeTitle = (title || 'transcript').replace(/[/\\?%*:|"<>]/g, '_');
  const exportTranscript = transcript ?? {
    tid: video?.tid ?? 'generic',
    vid: video?.vid ?? '',
    source: 'asr' as const,
    lang: primaryLang || 'unknown',
    cues,
    fetchedAt: Date.now(),
  };

  const exportFile = (format: TranscriptExportFormat) => {
    setOpen(false);
    if (format === 'srt') downloadFile(exportToSrt(cues), `${safeTitle}.srt`, 'text/plain;charset=utf-8');
    if (format === 'vtt') downloadFile(exportToVtt(cues), `${safeTitle}.vtt`, 'text/vtt;charset=utf-8');
    if (format === 'txt') downloadFile(exportToTxt(cues, includeTimestamps), `${safeTitle}.txt`, 'text/plain;charset=utf-8');
    if (format === 'md') {
      downloadFile(
        exportToMarkdown(exportTranscript, { title, url: video?.url }, includeTimestamps),
        `${safeTitle}.md`,
        'text/markdown;charset=utf-8',
      );
    }
    if (format === 'json') {
      downloadFile(exportToJson({ ...exportTranscript }, { title }), `${safeTitle}.json`, 'application/json;charset=utf-8');
    }
    if (format === 'bi-srt') {
      downloadFile(exportBilingualToSrt(alignments), `${safeTitle}.bilingual.srt`, 'text/plain;charset=utf-8');
    }
    if (format === 'bi-txt') {
      downloadFile(exportBilingualToTxt(alignments, includeTimestamps), `${safeTitle}.bilingual.txt`, 'text/plain;charset=utf-8');
    }
    if (format === 'bi-md') {
      const bundle = {
        primary: exportTranscript,
        targetLang: targetLang || 'zh-CN',
        alignments,
      };
      downloadFile(
        exportBilingualToMarkdown(bundle, { title, url: video?.url }, includeTimestamps),
        `${safeTitle}.bilingual.md`,
        'text/markdown;charset=utf-8',
      );
    }
  };

  const options: Array<[TranscriptExportFormat, string]> = [
    ['srt', 'SRT 字幕 (.srt)'],
    ['vtt', 'VTT 字幕 (.vtt)'],
    ['txt', '纯文本 (.txt)'],
    ['md', 'Markdown (.md)'],
    ['json', 'JSON 数据 (.json)'],
  ];
  const hasTranslation = alignments.some((alignment) => alignment.translatedCue);
  const defaultMeta = DEFAULT_FORMAT_MAP[defaultFormat] || DEFAULT_FORMAT_MAP.markdown;

  return (
    <div className="relative inline-flex items-center rounded border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-800" ref={menuRef}>
      <button
        type="button"
        onClick={() => exportFile(defaultMeta.format)}
        className="inline-flex items-center gap-1 rounded-l px-1.5 py-0.5 text-xs text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-700 dark:hover:text-white"
        title={`按默认格式导出 (${defaultMeta.label})`}
        aria-label={`按默认格式导出 (${defaultMeta.label})`}
      >
        <DownloadIcon className="h-3.5 w-3.5" />
        <span className="text-[11px] font-medium">导出 ({defaultMeta.ext})</span>
      </button>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="border-l border-neutral-200 px-1 py-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:border-neutral-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
        title="更多导出格式"
        aria-label="更多导出格式"
      >
        <ChevronRightIcon className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : 'rotate-0'}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-40 rounded-lg border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-800">
          {options.map(([format, label]) => {
            const isDefault = format === defaultMeta.format;
            return (
              <button
                type="button"
                key={format}
                onClick={() => exportFile(format)}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-neutral-100 dark:hover:bg-neutral-700 ${
                  isDefault ? 'font-medium text-blue-600 dark:text-blue-400' : 'text-neutral-700 dark:text-neutral-200'
                }`}
              >
                <span>{label}</span>
                {isDefault && <span className="text-[10px] text-blue-500">默认</span>}
              </button>
            );
          })}
          {hasTranslation && (
            <>
              <div className="my-1 border-t border-neutral-200 dark:border-neutral-700" />
              {(
                [
                  ['bi-srt', '双语 SRT (.srt)'],
                  ['bi-md', '双语 Markdown (.md)'],
                  ['bi-txt', '双语纯文本 (.txt)'],
                ] as const
              ).map(([format, label]) => (
                <button
                  type="button"
                  key={format}
                  onClick={() => exportFile(format)}
                  className="flex w-full items-center px-3 py-1.5 text-left text-xs font-medium text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                >
                  {label}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function HighlightedText({ text, matchIndices }: { text: string; matchIndices?: Array<[number, number]> }) {
  if (!matchIndices?.length) return <span>{text}</span>;
  const parts: ReactNode[] = [];
  let last = 0;
  matchIndices.forEach(([start, end], index) => {
    if (start > last) parts.push(text.slice(last, start));
    parts.push(
      <mark key={index} className="rounded bg-amber-200 px-0.5 text-neutral-900">
        {text.slice(start, end)}
      </mark>,
    );
    last = end;
  });
  if (last < text.length) parts.push(text.slice(last));
  return <span>{parts}</span>;
}

function TranscriptPane({
  video,
  title,
  primaryLang,
  cues,
  transcript,
  currentMs,
  onSeek,
  onAskSelection,
  subtitleSettings = DEFAULT_SETTINGS.subtitle,
  exportSettings = DEFAULT_SETTINGS.export,
  memberProjectIds,
  loadingMemberships = false,
  onOpenProjectSelect,
}: {
  video?: VideoInfo | null;
  title?: string;
  primaryLang?: string;
  cues: Cue[];
  transcript?: Transcript | null;
  currentMs: number;
  onSeek: (ms: number) => void;
  onAskSelection?: (text: string) => void;
  subtitleSettings?: SubtitleSettings;
  exportSettings?: ExportSettings;
  memberProjectIds?: Set<string>;
  loadingMemberships?: boolean;
  onOpenProjectSelect?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [selection, setSelection] = useState<string | null>(null);
  const [selectionPos, setSelectionPos] = useState<{ x: number; y: number } | null>(null);
  type IndexUiStatus = 'idle' | 'indexing' | 'indexed' | 'error';
  const currentVideoIdentity = video ? `${video.tid}:${video.vid}` : '';
  const [indexRecord, setIndexRecord] = useState<{ identity: string; status: IndexUiStatus }>({
    identity: currentVideoIdentity,
    status: 'idle',
  });
  const [prevVideoIdentity, setPrevVideoIdentity] = useState(currentVideoIdentity);
  const indexResetTimerRef = useRef<number | null>(null);
  const indexReqGenRef = useRef<number>(0);
  const currentVideoIdentityRef = useRef<string>(currentVideoIdentity);
  currentVideoIdentityRef.current = currentVideoIdentity;

  if (prevVideoIdentity !== currentVideoIdentity) {
    setPrevVideoIdentity(currentVideoIdentity);
    setIndexRecord({ identity: currentVideoIdentity, status: 'idle' });
    indexReqGenRef.current += 1;
    if (indexResetTimerRef.current !== null) {
      window.clearTimeout(indexResetTimerRef.current);
      indexResetTimerRef.current = null;
    }
  }

  const indexState: IndexUiStatus =
    indexRecord.identity === currentVideoIdentity ? indexRecord.status : 'idle';
  const activeRef = useRef<HTMLButtonElement>(null);
  const translation = useTranslation(video ?? null, cues, {
    targetLang: subtitleSettings.targetLang,
    bilingual: subtitleSettings.bilingual,
    sourceLang: primaryLang,
  });
  const activeIdx = useMemo(() => activeCueIndex(cues, currentMs), [cues, currentMs]);
  const searchResults = useMemo(
    () => (query.trim() ? searchTranscript(cues, query) : null),
    [cues, query],
  );
  const searchMap = useMemo(() => {
    if (!searchResults) return null;
    return new Map(searchResults.map((result) => [result.cue.idx, result.matchIndices]));
  }, [searchResults]);
  const displayedCues = useMemo(
    () => (searchResults ? searchResults.map((result) => result.cue) : cues),
    [cues, searchResults],
  );

  useEffect(() => {
    return () => {
      indexReqGenRef.current += 1;
      if (indexResetTimerRef.current !== null) {
        window.clearTimeout(indexResetTimerRef.current);
        indexResetTimerRef.current = null;
      }
    };
  }, [currentVideoIdentity]);

  useEffect(() => {
    if (follow && !query.trim()) activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeIdx, follow, query]);

  const hasJoinedProjects = Boolean(memberProjectIds && memberProjectIds.size > 0);
  const isMembershipPending = Boolean(loadingMemberships);

  const indexKnowledge = async () => {
    if (!video || cues.length === 0 || indexState === 'indexing' || !hasJoinedProjects || isMembershipPending) return;
    const invocationIdentity = currentVideoIdentity;
    const invocationGen = ++indexReqGenRef.current;
    setIndexRecord({ identity: invocationIdentity, status: 'indexing' });
    const effectiveTranscript: Transcript = transcript ?? {
      tid: video.tid,
      vid: video.vid,
      source: 'asr',
      lang: primaryLang || 'unknown',
      cues,
      fetchedAt: Date.now(),
    };
    let nextStatus: IndexUiStatus;
    try {
      const result = await send({
        type: 'INDEX_TRANSCRIPT',
        video: { tid: video.tid, vid: video.vid },
        title: title || video.title || '未命名视频',
        transcript: effectiveTranscript,
        url: video.url,
      });
      nextStatus = result && result.ok ? 'indexed' : 'error';
    } catch {
      nextStatus = 'error';
    }

    if (invocationGen !== indexReqGenRef.current || invocationIdentity !== currentVideoIdentityRef.current) {
      return;
    }

    setIndexRecord({ identity: invocationIdentity, status: nextStatus });
    if (indexResetTimerRef.current !== null) {
      window.clearTimeout(indexResetTimerRef.current);
      indexResetTimerRef.current = null;
    }
    indexResetTimerRef.current = window.setTimeout(() => {
      if (invocationGen !== indexReqGenRef.current || invocationIdentity !== currentVideoIdentityRef.current) {
        return;
      }
      setIndexRecord({ identity: invocationIdentity, status: 'idle' });
      indexResetTimerRef.current = null;
    }, 3000);
  };

  const handleMouseUp = () => {
    const selected = window.getSelection();
    const text = selected?.toString().trim();
    const rect = selected?.rangeCount ? selected.getRangeAt(0).getBoundingClientRect() : null;
    if (text && text.length > 1 && rect) {
      setSelection(text);
      setSelectionPos({ x: rect.left, y: rect.bottom + 4 });
    } else {
      setSelection(null);
      setSelectionPos(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="transcript-pane" onMouseUp={handleMouseUp}>
      <div className="border-b border-neutral-200/80 px-2 py-1.5 dark:border-neutral-800">
        <div className="relative flex items-center">
          <SearchIcon className="absolute left-2 h-3.5 w-3.5 text-neutral-400" />
          <input
            type="search"
            className="w-full rounded-md border border-neutral-200 bg-neutral-50 py-1 pl-7 pr-7 text-xs outline-none dark:border-neutral-700 dark:bg-neutral-800"
            placeholder="在字幕中搜索关键词…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 text-neutral-400"
              title="清除搜索"
            >
              <XIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-neutral-200/80 px-3 py-1.5 dark:border-neutral-800">
        <div className="flex items-center gap-2">
          <Switch checked={follow} onChange={setFollow} label="跟随播放" />
          {translation.translatedTranscript && (
            <div className="flex rounded bg-neutral-100 p-0.5 dark:bg-neutral-800">
              {(['original', 'translation', 'bilingual'] as const).map((mode) => (
                <button
                  type="button"
                  key={mode}
                  onClick={() => translation.setViewMode(mode)}
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    translation.viewMode === mode
                      ? 'bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-100'
                      : 'text-neutral-500'
                  }`}
                >
                  {mode === 'original' ? '原文' : mode === 'translation' ? '译文' : '双语'}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {translation.translating ? (
            <div className="flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600">
              <RefreshIcon className="h-2.5 w-2.5 animate-spin" />
              {translation.progress ? `${translation.progress.done}/${translation.progress.total}` : '翻译中…'}
              <button type="button" onClick={translation.abortTranslate} title="取消翻译">
                <XIcon className="h-2.5 w-2.5" />
              </button>
            </div>
          ) : !translation.translatedTranscript ? (
            <button
              type="button"
              onClick={() => translation.startTranslate(subtitleSettings.targetLang)}
              className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-600"
              title={`使用当前 AI 模型将字幕翻译为${getTargetLangLabel(subtitleSettings.targetLang)}`}
              disabled={cues.length === 0}
            >
              AI 翻译
            </button>
          ) : null}
          {hasJoinedProjects ? (
            <button
              type="button"
              data-testid="transcript-index-btn"
              onClick={() => void indexKnowledge()}
              disabled={indexState === 'indexing' || cues.length === 0 || !video || isMembershipPending}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
              title={
                !video
                  ? '当前标签页没有检测到视频'
                  : isMembershipPending
                    ? '项目加载中…'
                    : cues.length === 0
                      ? '暂无字幕可更新'
                      : '更新当前视频在关联项目中的知识'
              }
              aria-label={
                indexState === 'indexing'
                  ? '更新中…'
                  : indexState === 'indexed'
                    ? '已更新'
                    : indexState === 'error'
                      ? '更新失败'
                      : '更新项目知识'
              }
            >
              <RefreshIcon className={`h-3 w-3 ${indexState === 'indexing' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              <span>
                {indexState === 'indexing'
                  ? '更新中…'
                  : indexState === 'indexed'
                    ? '已更新'
                    : indexState === 'error'
                      ? '更新失败'
                      : '更新项目知识'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="transcript-join-project-btn"
              onClick={onOpenProjectSelect}
              disabled={isMembershipPending || !video}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
              title={
                !video
                  ? '当前标签页没有检测到视频'
                  : isMembershipPending
                    ? '项目加载中…'
                    : '将当前视频加入项目'
              }
              aria-label="加入项目"
            >
              <FolderPlusIcon className="h-3 w-3 text-neutral-500 dark:text-neutral-400" />
              <span>加入项目</span>
            </button>
          )}
          <span className="text-[11px] text-neutral-400">
            {searchResults ? `找到 ${searchResults.length} 处匹配` : `共 ${cues.length} 句`}
          </span>
          <ExportTranscriptMenu
            title={title}
            video={video}
            transcript={transcript}
            cues={cues}
            alignments={translation.alignments}
            primaryLang={primaryLang}
            targetLang={subtitleSettings.targetLang}
            defaultFormat={exportSettings.defaultFormat}
            includeTimestamps={exportSettings.includeTimestamps}
          />
        </div>
      </div>

      {translation.error && (
        <div className="border-b border-red-200 bg-red-50 px-3 py-1 text-[11px] text-red-600">{translation.error}</div>
      )}

      {displayedCues.length === 0 ? (
        <p className="flex-1 p-4 text-center text-xs text-neutral-400">
          {cues.length === 0 ? '还没有加载字幕。' : `未找到包含 “${query}” 的字幕`}
        </p>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {displayedCues.map((cue) => {
            const isActive = cue.idx === activeIdx;
            const translatedText = translation.alignments[cue.idx]?.translatedCue?.content;
            const matches = searchMap?.get(cue.idx);
            const sizeStyle = FONT_SIZE_STYLES[subtitleSettings.fontSize] || FONT_SIZE_STYLES.sm;
            return (
              <button
                type="button"
                key={cue.idx}
                ref={isActive ? activeRef : undefined}
                className={`flex w-full items-start gap-2.5 border-l-[3px] px-3 py-1.5 text-left transition-colors hover:bg-neutral-100/80 dark:hover:bg-neutral-800/70 ${
                  isActive
                    ? 'border-blue-600 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                    : 'border-transparent'
                }`}
                onClick={() => onSeek(cue.fromMs)}
                data-cue-idx={cue.idx}
                data-font-size={subtitleSettings.fontSize}
              >
                <span
                  className={`shrink-0 font-mono ${sizeStyle.timestamp} ${
                    isActive ? 'font-semibold text-blue-600 dark:text-blue-400' : 'text-neutral-400 dark:text-neutral-500'
                  }`}
                >
                  {formatTimestamp(cue.fromMs)}
                </span>
                <span
                  className={`flex min-w-0 flex-1 flex-col ${sizeStyle.cueText} leading-relaxed ${
                    isActive ? 'font-medium text-neutral-900 dark:text-neutral-100' : 'text-neutral-700 dark:text-neutral-300'
                  }`}
                >
                  {translation.viewMode === 'translation' && translatedText ? (
                    translatedText
                  ) : (
                    <>
                      <HighlightedText text={cue.content} matchIndices={matches} />
                      {translation.viewMode === 'bilingual' && translatedText && (
                        <span className={`mt-0.5 ${sizeStyle.translatedSecondary} text-neutral-500`}>{translatedText}</span>
                      )}
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {selection && selectionPos && (
        <div
          className="fixed z-30 flex items-center gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-800"
          style={{
            top: `${Math.min(selectionPos.y, window.innerHeight - 50)}px`,
            left: `${Math.max(10, Math.min(selectionPos.x, window.innerWidth - 140))}px`,
          }}
        >
          <button
            type="button"
            disabled={!onAskSelection}
            onClick={() => {
              if (!onAskSelection) return;
              onAskSelection(selection);
              setSelection(null);
              setSelectionPos(null);
            }}
            className="rounded px-2 py-0.5 text-xs font-medium text-blue-600 disabled:cursor-not-allowed disabled:text-neutral-400 dark:disabled:text-neutral-500"
            title={!onAskSelection ? '当前标签页没有检测到视频' : undefined}
          >
            提问
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(selection);
              setSelection(null);
              setSelectionPos(null);
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs text-neutral-600"
          >
            <CopyIcon className="h-3 w-3" />
            复制
          </button>
        </div>
      )}
    </div>
  );
}
