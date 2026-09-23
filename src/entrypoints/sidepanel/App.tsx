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
} from '@/core/messaging';
import {
  activeCueIndex,
  formatTimestamp,
  type Cue,
  type CueAlignment,
  type Tid,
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
import { ConversationDrawer } from './ConversationDrawer';
import { ChatMessageBubble } from '@/entrypoints/shared/ChatMessageBubble';
import { ProjectSelectDrawer } from './ProjectSelectDrawer';
import { handleReferenceTimeAction, isCurrentVideoReference, openExternalUrl, ExternalLinkIcon } from './ReferenceList';
import {
  ContextPill,
  EmptyStateCard,
  IconButton,
  OverflowMenu,
  type OverflowMenuItem,
} from '@/ui/components';
import { useTheme } from '@/ui/useTheme';
import { useAsr } from './useAsr';
import { useChat, type ChatEntry, type ToolRun } from './useChat';
import { useConversations } from './useConversations';
import { useProjects } from './useProjects';
import { useTranslation } from './useTranslation';
import { useVideoState } from './useVideoState';
import {
  AlertCircleIcon,
  AudioWaveIcon,
  BookIcon,
  CameraIcon,
  ChatIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  FolderPlusIcon,
  HistoryIcon,
  InfoIcon,
  PlaySmallIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  StopIcon,
  WorkspaceIcon,
  XIcon,
} from './icons';

const LAST_TAB_STORAGE_KEY = 'ui.sidepanel.lastTab';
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

export function useIsNarrow(maxWidth = 380): boolean {
  const [isNarrow, setIsNarrow] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(`(max-width: ${maxWidth}px)`);
    setIsNarrow(Boolean(mql.matches));

    const handler = (e: MediaQueryListEvent | MediaQueryList) => {
      setIsNarrow(Boolean(e.matches));
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
      return () => {
        mql.removeEventListener('change', handler);
      };
    } else if (typeof (mql as unknown as { addListener?: (cb: unknown) => void }).addListener === 'function') {
      (mql as unknown as { addListener: (cb: unknown) => void }).addListener(handler);
      return () => {
        (mql as unknown as { removeListener?: (cb: unknown) => void }).removeListener?.(handler);
      };
    }
  }, [maxWidth]);

  return isNarrow;
}

export function App() {
  useTheme();
  const { tabId, state, loading, failure, refresh, fetchTranscript, seek } = useVideoState();
  const asr = useAsr(refresh);
  const [tab, setTab] = useState<Tab>('chat');
  const savedTabRef = useRef<Tab | null>(null);
  const userInteractedTabRef = useRef(false);
  const tabWriteCountRef = useRef(0);
  const prevTranscriptRef = useRef<Transcript | null | undefined>(undefined);
  const prevVideoIdentityRef = useRef<string | null | undefined>(undefined);
  const videoLifecycleGenRef = useRef(0);
  const chatSessionIdRef = useRef<string | null>(null);
  const chatReadyRef = useRef(false);
  const chatRestoringRef = useRef(false);
  const latestStateRef = useRef({
    video: state.video,
    transcript: state.transcript,
    autoFetch: false,
    saveHistory: null as boolean | null,
    chatEntriesLength: 0,
  });
  const [autoFetch, setAutoFetch] = useState(false);
  const [asrEnabled, setAsrEnabled] = useState(false);
  const [saveHistory, setSaveHistory] = useState<boolean | null>(null);
  const [quickPrompts, setQuickPrompts] = useState<PromptPreset[]>([]);
  const [subtitleSettings, setSubtitleSettings] = useState<SubtitleSettings>(DEFAULT_SETTINGS.subtitle);
  const [exportSettings, setExportSettings] = useState<ExportSettings>(DEFAULT_SETTINGS.export);
  const [showHistory, setShowHistory] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const isNarrow = useIsNarrow(380);
  const [scopeOverflowOpen, setScopeOverflowOpen] = useState(false);
  const scopeOverflowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scopeOverflowOpen) return;
    function handleClickOutside(e: MouseEvent | TouchEvent) {
      if (scopeOverflowRef.current && !scopeOverflowRef.current.contains(e.target as Node)) {
        setScopeOverflowOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setScopeOverflowOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [scopeOverflowOpen]);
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
  chatSessionIdRef.current = conversations.activeId;
  chatReadyRef.current = chat.ready;
  chatRestoringRef.current = chat.restoring;
  const chatEntriesRef = useRef(chat.entries);
  chatEntriesRef.current = chat.entries;
  const videoKey = state.video ? makeVideoKey(state.video) : null;
  const currentVideoIdentity = videoKey;
  const videoKeyRef = useRef<string | null>(videoKey);
  videoKeyRef.current = videoKey;
  latestStateRef.current = {
    video: state.video,
    transcript: state.transcript,
    autoFetch,
    saveHistory,
    chatEntriesLength: chat.entries.length,
  };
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

  /**
   * The line under the title. Both halves come from what the tab actually
   * reports, so it is absent rather than approximate when there is no video.
   */
  const videoMeta = useMemo(() => {
    const video = state.video;
    if (!video) return null;
    const duration =
      Number.isFinite(video.durationMs) && video.durationMs > 0
        ? formatTimestamp(video.durationMs)
        : null;
    if (!duration) return null;
    return { duration, site: SITE_LABEL[video.tid] };
  }, [state.video]);

  const cueCount = state.transcript?.cues.length ?? asr.cues.length;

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
    (text: string, attachments?: ChatAttachment[], atMs?: number) => {
      if (hasVideo && tabId != null) {
        void queueChatAction((currentChat) =>
          currentChat.send(tabId, text, attachments, atMs),
        );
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

  useEffect(() => {
    let isMounted = true;
    const readGen = tabWriteCountRef.current;
    const mountLifecycleGen = videoLifecycleGenRef.current;

    void (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
          const res = await chrome.storage.local.get(LAST_TAB_STORAGE_KEY);
          if (!isMounted) return;
          // Race-safety guard 1: if user switched tab or a write was initiated while GET was in flight, discard!
          if (tabWriteCountRef.current > readGen || userInteractedTabRef.current) {
            return;
          }
          const val = res?.[LAST_TAB_STORAGE_KEY];
          if (val === 'chat' || val === 'transcript') {
            savedTabRef.current = val;
            // Race-safety guard 2: Check current live state at resolution time!
            const { video, transcript, autoFetch: currentAutoFetch, chatEntriesLength } = latestStateRef.current;
            const settingsLoaded = saveHistoryRef.current !== null;
            const isCurrentForcedToTranscript = Boolean(
              settingsLoaded && video && !transcript && !currentAutoFetch && chatEntriesLength === 0,
            );
            // Stale GET must NEVER override forced transcript on the current video!
            if (isCurrentForcedToTranscript) {
              return;
            }
            // If video changed while GET was in flight, the new video lifecycle already set the tab
            if (videoLifecycleGenRef.current !== mountLifecycleGen) {
              return;
            }
            setTab(val);
          }
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const prevTranscript = prevTranscriptRef.current;
    prevTranscriptRef.current = state.transcript;

    const prevIdentity = prevVideoIdentityRef.current;
    const isFirstMount = prevIdentity === undefined;
    const isIdentityTransition = !isFirstMount && currentVideoIdentity !== prevIdentity;
    prevVideoIdentityRef.current = currentVideoIdentity;

    // Every video identity transition (including null -> videoKey, videoA -> videoB, video -> null)
    // is a new video lifecycle!
    if (isIdentityTransition) {
      videoLifecycleGenRef.current += 1;
      // Reset interaction lock: choice on no-video or previous video does NOT lock the new video
      userInteractedTabRef.current = false;

      // If transition lands on an unfetched video, force subtitle tab
      if (state.video && !state.transcript && !autoFetch) {
        setTab('transcript');
        return;
      }
      // Otherwise restore remembered tab (defaults to chat)
      setTab(savedTabRef.current ?? 'chat');
      return;
    }

    if (userInteractedTabRef.current) {
      return;
    }

    const settingsLoaded = saveHistory !== null;

    // 1. 无字幕且未抓取（有视频、无字幕、已加载配置且未开启自动抓取、当前会话无消息） -> 强制落「字幕」tab
    if (settingsLoaded && hasVideo && !state.transcript && !autoFetch && chat.entries.length === 0) {
      setTab('transcript');
      return;
    }

    // 2. autoFetchOnLoad 开启且抓取成功（从无字幕变为有字幕） -> 恢复 ui.sidepanel.lastTab
    if (autoFetch && prevTranscript === null && state.transcript != null) {
      setTab(savedTabRef.current ?? 'chat');
      return;
    }

    // 3. 其余情况 -> 恢复 ui.sidepanel.lastTab，缺省为「对话」
    if (prevTranscript === undefined) {
      if (!hasVideo || state.transcript || chat.entries.length > 0) {
        setTab(savedTabRef.current ?? 'chat');
      }
    }
  }, [autoFetch, chat.entries.length, currentVideoIdentity, hasVideo, saveHistory, state.transcript, state.video]);

  const handleSelectTab = useCallback((nextTab: Tab) => {
    tabWriteCountRef.current += 1;
    userInteractedTabRef.current = true;
    savedTabRef.current = nextTab;
    setTab(nextTab);
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
        void chrome.storage.local.set({ [LAST_TAB_STORAGE_KEY]: nextTab }).catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  const handleAskSelection = (text: string) => {
    if (!hasVideo || tabId == null) return;
    handleSelectTab('chat');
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

    const activateTab = async (tab: chrome.tabs.Tab) => {
      if (typeof tab.id !== 'number') return;
      await chrome.tabs.update(tab.id, { active: true });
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
          await activateTab(firstTab);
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
              await activateTab(retryFirstTab);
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

  const overflowMenuItems: OverflowMenuItem[] = useMemo(() => {
    const items: OverflowMenuItem[] = [
      {
        id: 'history',
        label: '历史会话',
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        title: '历史会话',
        'aria-label': '历史会话',
        onClick: () => setShowHistory((open) => !open),
        'data-testid': 'sidepanel-history-menu-item',
      },
      {
        id: 'join-project',
        label: '加入项目',
        icon: <FolderPlusIcon className="h-3.5 w-3.5 text-accent" />,
        title: !hasVideo
          ? '当前标签页没有检测到视频'
          : projects.loadingMemberships
            ? '项目加载中…'
            : '将当前视频加入项目',
        'aria-label': '加入项目',
        disabled: !hasVideo || projects.loadingMemberships,
        count: projects.memberProjectIds.size > 0 ? projects.memberProjectIds.size : undefined,
        onClick: () => setShowProjects(true),
        'data-testid': 'sidepanel-join-project-menu-item',
      },
      {
        id: 'open-workspace',
        label: '打开 Workspace',
        icon: <WorkspaceIcon className="h-3.5 w-3.5 text-fg-subtle" />,
        title: '打开 Workspace',
        'aria-label': '打开 Workspace',
        'data-testid': 'open-workspace-btn',
        onClick: handleOpenWorkspace,
      },
      {
        id: 'refetch-transcript',
        label: loading ? '加载中…' : state.transcript ? '重新抓取' : '抓取字幕',
        icon: <RefreshIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />,
        disabled: !hasVideo || loading,
        onClick: () => void fetchTranscript(state.transcript != null),
        'data-testid': 'overflow-menu-refetch',
      },
    ];

    if (asrEnabled) {
      items.push({
        id: 'toggle-asr',
        label: asr.armed ? '取消等待' : asr.running ? '停止识别' : '语音识别',
        icon: <AudioWaveIcon className={`h-3.5 w-3.5 ${asr.running ? 'animate-pulse text-red-500 motion-reduce:animate-none' : ''}`} />,
        disabled: !hasVideo || tabId == null,
        onClick: () => (asr.running ? asr.stop() : tabId != null && asr.start(tabId)),
        'data-testid': 'overflow-menu-asr',
      });
    }

    items.push({
      id: 'open-settings',
      label: '设置',
      icon: <SettingsIcon className="h-3.5 w-3.5" />,
      onClick: () => void chrome.runtime.openOptionsPage(),
      'data-testid': 'overflow-menu-settings',
    });

    return items;
  }, [
    asr,
    asrEnabled,
    fetchTranscript,
    handleOpenWorkspace,
    hasVideo,
    loading,
    projects.loadingMemberships,
    projects.memberProjectIds.size,
    setShowHistory,
    setShowProjects,
    state.transcript,
    tabId,
  ]);

  const handleExportConversation = useCallback(async (conversation: Conversation) => {
    const targetSessionId = conversation.id;
    let messages: unknown;
    let fetchSucceeded = false;
    try {
      messages = await send({
        type: 'GET_CONVERSATION_MESSAGES',
        conversationId: targetSessionId,
      });
      fetchSucceeded = true;
    } catch {
      fetchSucceeded = false;
    }

    let entries: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [];
    if (fetchSucceeded && Array.isArray(messages) && messages.length > 0) {
      entries = messages
        .filter((m): m is { role: 'user' | 'assistant' | 'system'; content: string } =>
          Boolean(m && typeof m === 'object' && 'role' in m && 'content' in m),
        )
        .map((m) => ({ role: m.role, content: String(m.content) }));
    } else if (
      activeConversationIdRef.current === targetSessionId &&
      chatSessionIdRef.current === targetSessionId &&
      !chatRestoringRef.current
    ) {
      // Fallback to CURRENT live chat entries via live ref at resolution time
      entries = chatEntriesRef.current.map((e) => ({ role: e.role, content: e.text }));
    }

    if (entries.length === 0) return;

    const title = conversation.title || '会话记录';
    const safeTitle = title.replace(/[/\\?%*:|"<>]/g, '_');
    const markdown = exportConversationMarkdown(
      { title, createdAt: conversation.createdAt },
      entries,
    );
    downloadFile(markdown, `${safeTitle}.md`, 'text/markdown;charset=utf-8');
  }, []);

  const renderTranscriptEmptyState = () => {
    if (loading) {
      return (
        <EmptyStateCard
          testId="empty-state-loading"
          icon={<RefreshIcon className="h-8 w-8 animate-spin text-accent motion-reduce:animate-none" />}
          title="正在抓取字幕…"
          description="正在从当前视频提取字幕数据，请稍候…"
        />
      );
    }

    if (failure === 'login-required' || (state.video?.needLoginSubtitle && !state.transcript)) {
      return (
        <EmptyStateCard
          testId="empty-state-login-required"
          icon={<AlertCircleIcon className="h-8 w-8 text-amber-500" />}
          title="需要登录 B 站"
          description="B 站部分视频字幕仅向登录用户提供，请登录后重试。"
          primaryAction={{
            label: '去登录 B 站',
            icon: <ExternalLinkIcon className="h-3.5 w-3.5" />,
            onClick: () => void chrome.tabs.create({ url: 'https://passport.bilibili.com/login' }),
            testId: 'empty-state-bilibili-login',
          }}
          secondaryAction={{
            label: '重试抓取',
            icon: <RefreshIcon className="h-3.5 w-3.5" />,
            onClick: () => void fetchTranscript(true),
            testId: 'empty-state-retry-fetch',
          }}
        />
      );
    }

    if (failure === 'unsupported-site') {
      return (
        <EmptyStateCard
          testId="empty-state-unsupported-site"
          icon={<AlertCircleIcon className="h-8 w-8 text-fg-subtle" />}
          title="暂不支持此网站"
          description="当前网站尚未被默认识别。如果页面包含标准 HTML5 视频，可在设置中添加该站点。"
          primaryAction={{
            label: '添加此站点',
            icon: <SettingsIcon className="h-3.5 w-3.5" />,
            onClick: () => void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#sites') }),
            testId: 'empty-state-add-site',
          }}
        />
      );
    }

    if (failure === 'network-error') {
      return (
        <EmptyStateCard
          testId="empty-state-network-error"
          icon={<AlertCircleIcon className="h-8 w-8 text-red-500" />}
          title="字幕抓取失败"
          description="通信异常，详情请查看 Service Worker 控制台。"
          primaryAction={{
            label: '重试抓取',
            icon: <RefreshIcon className="h-3.5 w-3.5" />,
            onClick: () => void fetchTranscript(true),
            testId: 'empty-state-retry-fetch',
          }}
        />
      );
    }

    if (failure === 'no-subtitles') {
      return (
        <EmptyStateCard
          testId="empty-state-no-subtitles"
          icon={<AlertCircleIcon className="h-8 w-8 text-amber-500" />}
          title="未发现可用字幕"
          description={
            asrEnabled
              ? '该视频未提供官方字幕轨道，可使用语音识别生成字幕。'
              : '该视频未提供官方字幕轨道，可在设置中开启语音识别服务。'
          }
          primaryAction={
            asrEnabled
              ? {
                  label: asr.armed ? '取消等待' : asr.running ? '停止识别' : '语音识别',
                  icon: <AudioWaveIcon className="h-3.5 w-3.5" />,
                  onClick: () => (asr.running ? asr.stop() : tabId != null && asr.start(tabId)),
                  testId: 'empty-state-asr',
                }
              : {
                  label: '去设置开启语音识别',
                  icon: <SettingsIcon className="h-3.5 w-3.5" />,
                  onClick: () => void chrome.runtime.openOptionsPage(),
                  testId: 'empty-state-open-options-asr',
                }
          }
          secondaryAction={{
            label: '重试抓取',
            icon: <RefreshIcon className="h-3.5 w-3.5" />,
            onClick: () => void fetchTranscript(true),
            testId: 'empty-state-retry-fetch',
          }}
        />
      );
    }

    if (!hasVideo || failure === 'no-video') {
      return (
        <EmptyStateCard
          testId="empty-state-no-video"
          icon={<WorkspaceIcon className="h-8 w-8 text-fg-subtle" />}
          title="未检测到视频"
          description="当前标签页未找到正在播放的视频，可在工作区管理项目与知识。"
          primaryAction={{
            label: '打开工作区',
            icon: <WorkspaceIcon className="h-3.5 w-3.5" />,
            onClick: handleOpenWorkspace,
            testId: 'empty-state-open-workspace',
          }}
          secondaryAction={{
            label: '支持的站点',
            onClick: () => void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#sites') }),
            testId: 'empty-state-supported-sites',
          }}
        />
      );
    }

    // hasVideo && !state.transcript && !loading && !failure (视频未抓取)
    return (
      <EmptyStateCard
        testId="empty-state-unfetched"
        icon={<RefreshIcon className="h-8 w-8 text-fg-subtle" />}
        title="尚未获取字幕"
        description="当前视频尚未抓取字幕，获取字幕后可查看逐字稿并与 AI 深入交流。"
        primaryAction={{
          label: '抓取字幕',
          icon: <RefreshIcon className="h-3.5 w-3.5" />,
          onClick: () => void fetchTranscript(false),
          testId: 'empty-state-fetch-transcript',
        }}
        secondaryAction={
          asrEnabled
            ? {
                label: asr.armed ? '取消等待' : asr.running ? '停止识别' : '语音识别',
                icon: <AudioWaveIcon className="h-3.5 w-3.5" />,
                onClick: () => (asr.running ? asr.stop() : tabId != null && asr.start(tabId)),
                testId: 'empty-state-asr',
              }
            : undefined
        }
      />
    );
  };

  const allScopeChips: Array<{ id: string; node: ReactNode }> = [];
  if (hasVideo) {
    allScopeChips.push({
      id: '__video__',
      node: (
        <span
          key="__video__"
          data-testid="chat-context-video"
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent-soft-hover px-1.5 py-0.5 text-[11px] font-normal text-accent-text"
          title={state.video?.title ?? '当前视频'}
        >
          <span>当前视频</span>
        </span>
      ),
    });
  }
  if (resolvedScopeProjects.length > 0) {
    for (const p of resolvedScopeProjects) {
      allScopeChips.push({
        id: p.id,
        node: (
          <ContextPill
            key={p.id}
            label={p.name}
            size="sm"
            testId="chat-context-project-chip"
            icon={<FolderIcon className="h-2.5 w-2.5 shrink-0 opacity-60" />}
          />
        ),
      });
    }
  }

  const isScopeFolded = isNarrow && allScopeChips.length > 2;
  const visibleScopeChips = isScopeFolded ? allScopeChips.slice(0, 2) : allScopeChips;
  const overflowScopeChips = isScopeFolded ? allScopeChips.slice(2) : [];

  return (
    <div className="relative flex h-screen flex-col bg-panel text-body text-fg">
      <header className="relative flex flex-col shrink-0 px-4 pt-[14px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-[7px] min-w-0">
            <span
              className="h-[7px] w-[7px] shrink-0 rotate-45 border border-accent"
              aria-hidden="true"
            />
            <span className="font-serif text-[11.5px] uppercase tracking-[0.22em] text-accent font-normal">
              EX LIBRIS
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5" data-testid="sidepanel-header-actions">
            <IconButton
              icon={<PlusIcon className="h-4 w-4" />}
              label="新建会话"
              title="新建会话"
              aria-label="新建会话"
              size="sm"
              onClick={() => {
                setQueueError(null);
                void conversations.create().catch((error: unknown) => {
                  setQueueError(error instanceof Error ? error.message : String(error));
                });
              }}
            />
            <OverflowMenu
              triggerLabel="更多操作"
              data-testid="sidepanel-overflow-menu"
              triggerIcon={
                <svg className="h-4 w-4 text-fg-subtle" viewBox="0 0 16 16" fill="currentColor">
                  <circle cx="3" cy="8" r="1.5" />
                  <circle cx="8" cy="8" r="1.5" />
                  <circle cx="13" cy="8" r="1.5" />
                </svg>
              }
              items={overflowMenuItems}
            />
          </div>
        </div>

        <ConversationDrawer
          isOpen={showHistory}
          onClose={() => setShowHistory(false)}
          convs={conversations}
          onExportConversation={handleExportConversation}
        />

        {(asr.error || asr.stage) && (
          <div className="space-y-1 pt-1.5">
            {asr.error && <Note kind="error">{asr.error}</Note>}
            {asr.stage && <Note kind="info">{asr.stage}</Note>}
          </div>
        )}
      </header>

      {/* Tabs */}
      <nav className="flex items-baseline justify-between gap-3 px-4 pt-[13px] shrink-0">
        <div className="flex gap-5" role="tablist">
          {(['chat', 'transcript'] as const).map((name) => {
            const active = tab === name;
            const isTranscript = name === 'transcript';
            const disabled = isTranscript && !hasVideo;
            return (
              <button
                type="button"
                key={name}
                role="tab"
                aria-label={TAB_LABEL[name]}
                aria-selected={active}
                disabled={disabled}
                title={disabled ? '没有字幕可看' : undefined}
                className={`flex items-baseline gap-1.5 pb-[7px] font-serif text-[14.5px] transition-colors ${
                  active
                    ? 'text-fg-strong shadow-[inset_0_-1px_0_0_var(--vsub-accent)]'
                    : disabled
                      ? 'text-fg-disabled cursor-not-allowed'
                      : 'text-fg-muted hover:text-fg'
                }`}
                onClick={() => handleSelectTab(name)}
              >
                <span>{TAB_LABEL[name]}</span>
                {isTranscript && cueCount > 0 ? (
                  <span
                    data-testid="tab-transcript-count"
                    className={`font-mono text-[10px] ${active ? 'text-accent-label' : 'text-fg-subtle'}`}
                  >
                    {cueCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        {hasVideo ? (
          <span className="font-mono text-[9.5px] tracking-[0.1em] text-fg-subtle shrink-0">
            {formatTimestamp(state.currentMs)} · STAMPED
          </span>
        ) : null}
      </nav>

      {/* 唯一一条线 */}
      <div className="mx-4 h-[1px] bg-border shrink-0" />

      {/* 视频行与上下文 */}
      {hasVideo ? (
        <div className="flex flex-col gap-1 px-4 pt-2.5 font-mono text-[10px] text-fg-subtle shrink-0">
          <div
            className="flex items-center gap-2 min-w-0 truncate"
            title={state.video?.title ?? '此标签页没有视频'}
          >
            <span
              data-testid="sidepanel-video-title"
              className="truncate"
              title={state.video?.title ?? '此标签页没有视频'}
            >
              {state.video?.title ?? '此标签页没有视频'}
              {videoMeta ? ` · ${videoMeta.duration}` : ''}
            </span>
            {tab === 'chat' && conversations.activeConversation?.title ? (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span
                  className="truncate text-fg-muted"
                  title={conversations.activeConversation.title}
                >
                  {conversations.activeConversation.title}
                </span>
              </>
            ) : null}
          </div>

          <div
            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-fg-muted"
            data-testid="chat-context-area"
          >
            {videoMeta ? (
              <span
                data-testid="sidepanel-video-meta"
                className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] leading-none text-fg-subtle"
              >
                <span>{videoMeta.duration}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-accent-text">{videoMeta.site}</span>
              </span>
            ) : null}

            {isScopeProjectsPending ? (
              <span data-testid="chat-context-scope-loading" className="text-[11px] text-fg-subtle">
                项目加载中…
              </span>
            ) : allScopeChips.length > 0 ? (
              <>
                {visibleScopeChips.map((c) => c.node)}
                {overflowScopeChips.length > 0 && (
                  <div className="relative inline-flex" ref={scopeOverflowRef}>
                    <button
                      type="button"
                      onClick={() => setScopeOverflowOpen((prev) => !prev)}
                      aria-expanded={scopeOverflowOpen}
                      aria-label={`展开更多 ${overflowScopeChips.length} 个范围`}
                      title={`展开更多 ${overflowScopeChips.length} 个范围`}
                      data-testid="chat-context-overflow-trigger"
                      className="inline-flex shrink-0 items-center rounded-full bg-accent-soft-hover px-1.5 py-0.5 text-[11px] font-normal text-accent-text transition hover:bg-accent-soft"
                    >
                      +{overflowScopeChips.length}
                    </button>
                    {scopeOverflowOpen && (
                      <div
                        data-testid="chat-context-overflow-popover"
                        className="absolute left-0 top-full z-50 mt-1 flex max-w-[260px] flex-wrap gap-1.5 rounded-xl border border-subtle bg-panel p-2 shadow-lg"
                      >
                        {overflowScopeChips.map((c) => c.node)}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1 px-4 pt-2.5 font-mono text-[10px] text-fg-subtle shrink-0">
          {tab === 'chat' && conversations.activeConversation?.title ? (
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="truncate text-fg-muted"
                title={conversations.activeConversation.title}
              >
                {conversations.activeConversation.title}
              </span>
            </div>
          ) : null}
          <div
            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-fg-muted"
            data-testid="chat-context-area"
          >
            {isScopeProjectsPending ? (
              <span data-testid="chat-context-scope-loading" className="text-[11px] text-fg-subtle">
                项目加载中…
              </span>
            ) : allScopeChips.length > 0 ? (
              <>
                {visibleScopeChips.map((c) => c.node)}
                {overflowScopeChips.length > 0 && (
                  <div className="relative inline-flex" ref={scopeOverflowRef}>
                    <button
                      type="button"
                      onClick={() => setScopeOverflowOpen((prev) => !prev)}
                      aria-expanded={scopeOverflowOpen}
                      aria-label={`展开更多 ${overflowScopeChips.length} 个范围`}
                      title={`展开更多 ${overflowScopeChips.length} 个范围`}
                      data-testid="chat-context-overflow-trigger"
                      className="inline-flex shrink-0 items-center rounded-full bg-accent-soft-hover px-1.5 py-0.5 text-[11px] font-normal text-accent-text transition hover:bg-accent-soft"
                    >
                      +{overflowScopeChips.length}
                    </button>
                    {scopeOverflowOpen && (
                      <div
                        data-testid="chat-context-overflow-popover"
                        className="absolute left-0 top-full z-50 mt-1 flex max-w-[260px] flex-wrap gap-1.5 rounded-xl border border-subtle bg-panel p-2 shadow-lg"
                      >
                        {overflowScopeChips.map((c) => c.node)}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <span data-testid="chat-context-empty" className="text-[11px] text-fg-subtle">
                无上下文
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {tab === 'chat' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <ChatPane
            chat={chat}
            tabId={tabId}
            hasVideo={hasVideo}
            currentVideo={state.video}
            isProjectScoped={isProjectScoped}
            onSeek={seek}
            onReferenceTime={handleReferenceTime}
            hasTranscript={state.transcript != null}
            loadingTranscript={loading}
            onFetchTranscript={() => void fetchTranscript(false)}
            quickPrompts={quickPrompts}
            onSend={sendChat}
            onSummarize={summarizeChat}
            queueError={queueError}
            onDismissQueueError={() => setQueueError(null)}
            onOpenWorkspace={handleOpenWorkspace}
            currentCues={state.transcript?.cues ?? asr.cues}
            sourceLang={state.transcript?.lang}
            targetLang={subtitleSettings.targetLang}
            currentMs={state.currentMs}
          />
        </div>
      ) : state.transcript || asr.cues.length > 0 ? (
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
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-4">
          {renderTranscriptEmptyState()}
        </div>
      )}

      <ProjectSelectDrawer
        isOpen={showProjects}
        onClose={() => setShowProjects(false)}
        video={state.video}
        projectState={projects}
      />
    </div>
  );
}

const SITE_LABEL: Record<Tid, string> = {
  youtube: 'YouTube',
  bilibili: '哔哩哔哩',
  generic: '网页视频',
};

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
        'border-accent-soft bg-accent-soft text-accent-text',
      icon: <InfoIcon className="h-3.5 w-3.5 shrink-0 text-accent" />,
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
  loadingTranscript,
  onFetchTranscript,
  quickPrompts,
  onSend,
  onSummarize,
  queueError,
  onDismissQueueError,
  onOpenWorkspace,
  currentCues,
  sourceLang,
  targetLang,
  currentMs,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
  hasVideo: boolean;
  currentVideo?: VideoInfo | null;
  isProjectScoped: boolean;
  onSeek: (ms: number) => void;
  onReferenceTime?: (reference: MessageReference) => void;
  hasTranscript: boolean;
  loadingTranscript?: boolean;
  onFetchTranscript?: () => void;
  quickPrompts: PromptPreset[];
  onSend: (text: string, attachments?: ChatAttachment[], atMs?: number) => void;
  onSummarize: () => void;
  /** A message that never reached a chat turn, so `chat.error` cannot carry it. */
  queueError: string | null;
  onDismissQueueError: () => void;
  onOpenWorkspace?: () => void;
  currentCues?: Cue[];
  sourceLang?: string;
  targetLang?: string;
  currentMs?: number;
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
      <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5">
        {chat.entries.length === 0 && (
          <div className="space-y-3.5 p-2 text-fg-muted">
            {hasVideo ? null : isProjectScoped ? (
              /*
               * No card: with a video the composer placeholder and the prompt
               * chips already say what to do, so a box repeating it is just a
               * lid on an empty pane. Project scope keeps one line, because
               * nothing else on screen says the questions go to project
               * knowledge rather than to a video.
               */
              <p className="py-2 text-center text-meta text-fg-subtle">
                关于已关联项目，问点什么。
              </p>
            ) : (
              <EmptyStateCard
                testId="empty-state-no-video"
                kicker="AWAITING A FOLIO"
                title="这一页还没有视频。"
                description="在这个标签页打开 YouTube 或哔哩哔哩的视频，我会自动翻到那一页；也可以先去工作区，翻已经读过的。"
                primaryAction={{
                  label: '打开工作区',
                  icon: <WorkspaceIcon className="h-3.5 w-3.5" />,
                  onClick: onOpenWorkspace,
                  testId: 'empty-state-open-workspace',
                }}
                secondaryAction={{
                  label: '支持的站点',
                  onClick: () => void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#sites') }),
                  testId: 'empty-state-supported-sites',
                }}
              />
            )}
          </div>
        )}

        {chat.entries.map((entry, index) => (
          <ChatMessageBubble
            key={`${entry.role}-${index}`}
            skin="exlibris"
            entry={entry as ChatEntry & { references?: MessageReference[] }}
            onSeek={onSeek}
            onConfirm={chat.answerConfirm}
            onReferenceTime={onReferenceTime}
            currentVideo={currentVideo}
            currentCues={currentCues}
            sourceLang={sourceLang}
            targetLang={targetLang}
          />
        ))}

        {chat.error && (
          <div
            role="alert"
            className="flex items-start justify-between gap-1.5 rounded-xl border border-red-200 bg-red-50 p-2 text-meta text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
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
            className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-2 text-meta text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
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

      {hasVideo && !hasTranscript && (
        <div className="px-3 pb-1">
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-[6px] bg-amber-500/15 px-3 py-2 text-xs text-amber-200"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="truncate">当前视频暂无字幕，对话将基于无字幕模式降级运行。</span>
            </div>
            <button
              type="button"
              onClick={onFetchTranscript}
              disabled={loadingTranscript}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/30 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3 w-3 ${loadingTranscript ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              <span>{loadingTranscript ? '抓取中…' : '抓取字幕'}</span>
            </button>
          </div>
        </div>
      )}

      <ChatInput
        chat={chat}
        tabId={tabId}
        hasVideo={hasVideo}
        isProjectScoped={isProjectScoped}
        quickPrompts={enabledPrompts}
        onSend={onSend}
        onSummarize={onSummarize}
        currentMs={currentMs}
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
  onSend: (text: string, attachments?: ChatAttachment[], atMs?: number) => void,
  onSummarize: () => void,
  isProjectScoped: boolean,
  atMs?: number,
) {
  if (prompt.id === 'preset-summary') {
    if (hasVideo && tabId != null) onSummarize();
    return;
  }
  if (prompt.scope === 'video' || prompt.scope === 'selection') {
    if (hasVideo && tabId != null) onSend(prompt.prompt, undefined, atMs);
    return;
  }
  if ((hasVideo && tabId != null) || isProjectScoped) {
    onSend(prompt.prompt, undefined, hasVideo ? atMs : undefined);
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
  currentMs,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
  hasVideo: boolean;
  isProjectScoped: boolean;
  quickPrompts: PromptPreset[];
  onSend: (text: string, attachments?: ChatAttachment[], atMs?: number) => void;
  onSummarize: () => void;
  currentMs?: number;
}) {
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [anchorOn, setAnchorOn] = useState(true);

  const canShowAnchor =
    hasVideo && typeof currentMs === 'number' && Number.isFinite(currentMs) && currentMs >= 0;

  const effectiveAtMs = canShowAnchor && anchorOn ? currentMs : undefined;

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
      onSend(
        text || '请根据画面内容进行分析。',
        attachment ? [attachment] : undefined,
        effectiveAtMs,
      );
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

  const placeholderText = hasVideo
    ? canShowAnchor && anchorOn
      ? '就此印记展开探讨…'
      : '就整片展开探讨…'
    : isProjectScoped
      ? '向项目知识提问…'
      : '先打开一个视频，再回来问我';

  return (
    <div className="space-y-2.5 px-4 pb-4 pt-1">
      {quickPrompts.length > 0 && !chat.streaming && (
        <div className="grid grid-cols-2 gap-2">
          {quickPrompts.map((prompt) => (
            <button
              type="button"
              key={prompt.id}
              className="truncate rounded-[6px] border border-[rgb(var(--vsub-accent-rgb)/0.16)] bg-surface py-2.5 text-center font-serif text-[13.5px] text-fg-body transition hover:border-[rgb(var(--vsub-accent-rgb)/0.4)] disabled:opacity-40"
              disabled={isPromptDisabled(prompt, hasVideo, tabId, isProjectScoped)}
              onClick={() => runPrompt(chat, hasVideo, tabId, prompt, onSend, onSummarize, isProjectScoped, effectiveAtMs)}
            >
              {prompt.name}
            </button>
          ))}
        </div>
      )}
      <div className="dock relative rounded-[7px] border border-input bg-surface p-[5px_6px_6px] shadow-[var(--vsub-shadow-dock)] transition-all focus-within:border-accent">
        {captureError && (
          <div
            role="alert"
            className="mb-1.5 flex items-start gap-1.5 rounded-[6px] bg-amber-500/15 px-2 py-1 text-meta text-amber-200"
          >
            <span className="min-w-0 flex-1 break-words">{captureError}</span>
            <button
              type="button"
              onClick={() => setCaptureError(null)}
              className="shrink-0 text-amber-400"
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
              className="h-16 max-w-[120px] rounded-lg border border-subtle object-cover"
            />
            <button
              type="button"
              onClick={() => setAttachment(null)}
              className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-fg text-[10px] text-panel"
              title="移除截图"
            >
              ×
            </button>
          </div>
        )}
        <label className="sr-only" htmlFor="chat-input-textarea">提问</label>
        <textarea
          id="chat-input-textarea"
          className="w-full resize-none border-0 bg-transparent p-[8px_9px_6px] font-serif text-[14.5px] leading-[1.6] text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:text-fg-disabled"
          rows={2}
          value={draft}
          disabled={!hasVideo && !isProjectScoped}
          placeholder={placeholderText}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="flex items-center justify-between gap-2 px-[1px]">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void captureFrame()}
              disabled={!hasVideo || tabId == null || capturing}
              aria-label="截图提问"
              className="flex h-[30px] w-[30px] items-center justify-center rounded-[15px] border-0 bg-transparent text-fg-muted transition hover:bg-accent-soft hover:text-fg disabled:cursor-not-allowed disabled:text-fg-disabled disabled:hover:bg-transparent"
              title="截取当前播放的视频帧画面"
            >
              <CameraIcon className={`h-4 w-4 ${capturing ? 'animate-pulse' : ''}`} />
            </button>

            {canShowAnchor && (
              anchorOn ? (
                <span
                  data-testid="chat-time-anchor"
                  className="chip-in inline-flex h-[23px] items-center gap-1 rounded-[4px] bg-accent-soft-hover pl-2 pr-[3px] font-mono text-[10.5px] text-accent-text"
                >
                  <span>✦ {formatTimestamp(currentMs!)}</span>
                  <button
                    type="button"
                    onClick={() => setAnchorOn(false)}
                    data-testid="chat-time-anchor-clear"
                    aria-label="移除时间点，改为提问整片"
                    title="移除时间点，改为提问整片"
                    className="flex h-[17px] w-[17px] cursor-pointer items-center justify-center rounded-[3px] border-0 bg-transparent text-[rgb(var(--vsub-accent-rgb)/0.7)] hover:text-accent-text"
                  >
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                      <path d="M5 5l14 14M19 5L5 19" />
                    </svg>
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setAnchorOn(true)}
                  data-testid="chat-time-anchor-restore"
                  title="把当前播放时间点带上"
                  aria-label="把当前播放时间点带上"
                  className="chip-in inline-flex h-[23px] cursor-pointer items-center rounded-[4px] border border-[rgb(var(--vsub-accent-rgb)/0.18)] bg-transparent px-2 font-mono text-[10.5px] text-fg-muted hover:text-fg"
                >
                  ＋ {formatTimestamp(currentMs!)}
                </button>
              )
            )}
          </div>

          {chat.streaming ? (
            <button
              type="button"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-fg text-panel transition hover:opacity-90 motion-safe:active:scale-95"
              onClick={chat.abort}
              aria-label="停止"
              title="停止"
            >
              <StopIcon className="h-2.5 w-2.5" />
            </button>
          ) : (
            <button
              type="button"
              className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 transition-colors ${
                canSubmit
                  ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                  : 'cursor-not-allowed bg-accent-soft-hover text-fg-muted'
              }`}
              onClick={submit}
              disabled={!canSubmit}
              aria-label="发送"
              title="发送"
            >
              <SendIcon className="h-3.5 w-3.5" />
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
    <label className="inline-flex cursor-pointer select-none items-center gap-[7px]">
      <span className="relative inline-flex items-center">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <span
          className="h-[15px] w-[26px] rounded-[3px] transition-colors"
          style={{
            backgroundColor: checked ? 'rgb(var(--vsub-accent-rgb) / 0.5)' : 'rgb(var(--vsub-accent-rgb) / 0.14)',
          }}
        />
        <span
          className={`absolute top-[2px] h-[11px] w-[11px] rounded-[2px] transition-all ${
            checked ? 'left-[13px] bg-panel' : 'left-[2px] bg-fg-muted'
          }`}
        />
      </span>
      <span
        className={`font-serif text-[13px] transition-colors ${
          checked ? 'text-fg-body' : 'text-fg-muted'
        }`}
      >
        {label}
      </span>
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
    <div className="relative inline-flex items-center rounded-[4px] border border-[rgb(var(--vsub-accent-rgb)/0.18)] bg-panel" ref={menuRef}>
      <button
        type="button"
        onClick={() => exportFile(defaultMeta.format)}
        className="inline-flex items-center gap-1 rounded-l-[4px] px-1.5 py-0.5 text-control text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        title={`按默认格式导出 (${defaultMeta.label})`}
        aria-label={`按默认格式导出 (${defaultMeta.label})`}
      >
        <DownloadIcon className="h-3.5 w-3.5" />
        <span className="text-[11px] font-medium">导出 ({defaultMeta.ext})</span>
      </button>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="border-l border-[rgb(var(--vsub-accent-rgb)/0.18)] px-1 py-0.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg-muted"
        title="更多导出格式"
        aria-label="更多导出格式"
      >
        <ChevronRightIcon className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : 'rotate-0'}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-40 rounded-[4px] border border-[rgb(var(--vsub-accent-rgb)/0.18)] bg-panel py-1 shadow-lg">
          {options.map(([format, label]) => {
            const isDefault = format === defaultMeta.format;
            return (
              <button
                type="button"
                key={format}
                onClick={() => exportFile(format)}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-control transition-colors hover:bg-surface-hover ${
                  isDefault ? 'font-medium text-accent-text' : 'text-fg-body'
                }`}
              >
                <span>{label}</span>
                {isDefault && <span className="text-[10px] text-accent">默认</span>}
              </button>
            );
          })}
          {hasTranslation && (
            <>
              <div className="my-1 border-t border-subtle" />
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
                  className="flex w-full items-center px-3 py-1.5 text-left text-control font-medium text-accent-text transition-colors hover:bg-accent-soft"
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
}) {
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [requestedMode, setRequestedMode] = useState<'translation' | 'bilingual'>('translation');
  const [selection, setSelection] = useState<string | null>(null);
  const [selectionPos, setSelectionPos] = useState<{ x: number; y: number } | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** False until this pane has placed the playing line once. */
  const positionedRef = useRef(false);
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

  /**
   * Parks the playing line on the panel's eye line.
   *
   * `scrollIntoView({ block: 'center' })` centres it inside the scroller, but
   * the scroller starts a few hundred pixels down — under the Ex Libris header,
   * the tab bar, the toolbar, optional translation progress line, and the search box —
   * so "centred in the list" lands well below centred in the panel. Half the height
   * of that chrome is exactly the correction, and reading it from the list's own
   * position (`list.getBoundingClientRect().top`) keeps it right regardless of chrome height.
   */
  useEffect(() => {
    if (!follow || query.trim()) return;
    const list = listRef.current;
    const row = activeRef.current;
    if (!list || !row) return;

    // The first placement after this pane mounts — which is what you see on
    // arriving from 对话 — jumps. There is nothing to follow yet, so animating
    // it just makes you wait for the list to settle before you can read it.
    // Once you are here and playback moves the line along, the glide is the
    // point, so only the opening move is instant.
    const behavior: ScrollBehavior = positionedRef.current ? 'smooth' : 'auto';
    positionedRef.current = true;

    // Solving `listTop + row.offsetTop - scrollTop + rowH/2 == panelH/2` for
    // scrollTop, where panelH is `listTop + listH` because the list runs to the
    // bottom of the panel. Scrolling further down is what lifts the row.
    const chromeAbove = list.getBoundingClientRect().top;
    const target =
      row.offsetTop + row.clientHeight / 2 - list.clientHeight / 2 + chromeAbove / 2;
    list.scrollTo({ top: Math.max(0, target), behavior });
  }, [activeIdx, follow, query]);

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

  const handleViewModeClick = (mode: 'original' | 'translation' | 'bilingual') => {
    if (mode === 'original') {
      translation.setViewMode('original');
      return;
    }
    if (translation.translatedTranscript) {
      translation.setViewMode(mode);
      return;
    }
    setRequestedMode(mode);
    translation.setViewMode(mode);
    translation.startTranslate();
  };

  const handleCancelTranslation = () => {
    translation.abortTranslate();
    translation.setViewMode('original');
  };

  const isTranslated = Boolean(translation.translatedTranscript);

  const getTabStyleAndTitle = (mode: 'original' | 'translation' | 'bilingual') => {
    const isCurrent = translation.viewMode === mode;
    if (isCurrent) {
      return {
        className: 'text-fg-strong',
        style: { boxShadow: 'inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / .6)' },
        title: undefined,
      };
    }
    if (mode !== 'original' && !isTranslated) {
      return {
        className: 'text-fg-subtle',
        style: { boxShadow: 'inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / .22)' },
        title: `还没翻译 —— 点一下会先用当前模型翻译全部 ${cues.length} 条`,
      };
    }
    return {
      className: 'text-fg-subtle hover:text-fg',
      style: undefined,
      title: undefined,
    };
  };

  const originalTab = getTabStyleAndTitle('original');
  const translatedTab = getTabStyleAndTitle('translation');
  const bilingualTab = getTabStyleAndTitle('bilingual');

  const requestedLabel =
    translation.viewMode === 'bilingual' || requestedMode === 'bilingual'
      ? '双语'
      : '译文';

  const totalCues = translation.progress?.total ?? cues.length;
  const doneCues = translation.progress?.done ?? 0;
  const safePct = totalCues > 0 ? Math.min(100, Math.max(0, Math.round((doneCues / totalCues) * 100))) : 0;

  const bottomLabel = useMemo(() => {
    if (translation.translating) {
      return 'RENDERING…';
    }
    if (translation.viewMode === 'original') {
      const raw = (primaryLang || 'English').toLowerCase();
      const label = raw.startsWith('en')
        ? 'ENGLISH'
        : raw.startsWith('zh')
          ? '中文'
          : (primaryLang || 'ENGLISH').toUpperCase();
      return `SOURCE · ${label}`;
    }
    if (translation.viewMode === 'translation') {
      const targetLabel = getTargetLangLabel(subtitleSettings.targetLang);
      return `RENDERED · ${targetLabel.toUpperCase()}`;
    }
    return 'BILINGUAL PLATE';
  }, [translation.translating, translation.viewMode, primaryLang, subtitleSettings.targetLang]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="transcript-pane" onMouseUp={handleMouseUp}>
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2.5 px-4 pt-2.5 pb-1.5 shrink-0">
        <div className="flex items-center gap-2">
          <Switch checked={follow} onChange={setFollow} label="跟随播放" />
        </div>
        <div className="flex items-center gap-3">
          {searchResults ? (
            <span className="truncate text-[11px] tabular-nums text-fg-subtle">
              找到 {searchResults.length} 处匹配
            </span>
          ) : null}
          <div className="flex items-baseline gap-3" role="tablist" aria-label="字幕视图">
            <button
              type="button"
              data-testid="transcript-view-original"
              role="tab"
              aria-selected={translation.viewMode === 'original'}
              onClick={() => handleViewModeClick('original')}
              className={`border-0 bg-transparent pb-1 font-serif text-[13px] cursor-pointer transition-colors ${originalTab.className}`}
              style={originalTab.style}
            >
              原文
            </button>
            {translation.translating ? (
              <div
                data-testid="transcript-translating"
                className="inline-flex items-center gap-1.5 font-serif text-[13px]"
              >
                <span className="text-accent-text">{requestedLabel}</span>
                <span className="font-mono text-[10px] tabular-nums text-accent-label">
                  {doneCues}/{totalCues}
                </span>
                <button
                  type="button"
                  data-testid="transcript-translate-cancel"
                  onClick={handleCancelTranslation}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-fg-subtle transition-colors hover:text-fg cursor-pointer"
                  title="取消翻译"
                  aria-label="取消翻译"
                >
                  <XIcon className="h-2.5 w-2.5" />
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="transcript-view-translated"
                  role="tab"
                  aria-selected={translation.viewMode === 'translation'}
                  onClick={() => handleViewModeClick('translation')}
                  title={translatedTab.title}
                  className={`border-0 bg-transparent pb-1 font-serif text-[13px] cursor-pointer transition-colors ${translatedTab.className}`}
                  style={translatedTab.style}
                >
                  译文
                </button>
                <button
                  type="button"
                  data-testid="transcript-view-bilingual"
                  role="tab"
                  aria-selected={translation.viewMode === 'bilingual'}
                  onClick={() => handleViewModeClick('bilingual')}
                  title={bilingualTab.title}
                  className={`border-0 bg-transparent pb-1 font-serif text-[13px] cursor-pointer transition-colors ${bilingualTab.className}`}
                  style={bilingualTab.style}
                >
                  双语
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      {translation.translating && (
        <div
          data-testid="transcript-translate-progress"
          className="h-[2px] w-full shrink-0 overflow-hidden"
          style={{ backgroundColor: 'rgb(var(--vsub-accent-rgb) / 0.14)' }}
        >
          <div
            className="h-full bg-accent"
            style={{
              width: `${safePct}%`,
              transition: 'width .24s linear',
            }}
          />
        </div>
      )}

      {/* Subtitle Search Box */}
      <div className="px-3.5 pt-2.5 pb-1 shrink-0">
        <div className="flex items-center gap-2 rounded-[4px] border border-input bg-surface px-2.5 py-1.5 focus-within:border-[rgb(var(--vsub-accent-rgb)/0.4)] transition-colors">
          <span className="font-mono text-accent-label text-[11px] shrink-0 select-none">✦</span>
          <input
            type="search"
            className="flex-1 min-w-0 border-0 bg-transparent font-serif text-[13.5px] text-fg outline-none placeholder:text-fg-subtle"
            placeholder="在字幕中搜索关键词…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-fg-subtle transition-colors hover:text-fg cursor-pointer"
              title="清除搜索"
            >
              <XIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {translation.error && (
        <div className="bg-red-50 px-3 py-1 text-meta text-red-600 dark:bg-red-950/40 dark:text-red-300">{translation.error}</div>
      )}

      {displayedCues.length === 0 ? (
        <p className="flex-1 p-4 text-center text-meta text-fg-subtle">
          {cues.length === 0 ? '还没有加载字幕。' : `未找到包含 “${query}” 的字幕`}
        </p>
      ) : (
        <div ref={listRef} className="relative flex-1 space-y-1 overflow-y-auto px-3.5 py-2">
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
                className={`cue flex w-full items-start gap-2.5 rounded-[4px] p-2.5 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'border border-cue bg-cue'
                    : 'border border-transparent hover:bg-[rgb(var(--vsub-accent-rgb)/0.04)]'
                }`}
                style={isActive ? { boxShadow: 'inset 2px 0 0 0 var(--vsub-cue-bar)' } : undefined}
                onClick={() => onSeek(cue.fromMs)}
                data-cue-idx={cue.idx}
                data-font-size={subtitleSettings.fontSize}
              >
                <span
                  className={`cue-marker shrink-0 font-mono tabular-nums w-[52px] pt-0.5 text-[9.5px] ${
                    isActive ? 'cue-marker-playing font-bold text-accent-text' : 'text-fg-faint'
                  }`}
                >
                  {isActive ? '✦ ' : ''}{formatTimestamp(cue.fromMs)}
                </span>
                <span
                  className={`lines flex min-w-0 flex-1 flex-col gap-0.5 font-serif ${sizeStyle.cueText} leading-snug ${
                    isActive ? 'text-fg' : 'text-fg-quiet'
                  }`}
                >
                  {translation.viewMode === 'translation' && translatedText ? (
                    <span className="zh row-in font-serif text-[13px] leading-[1.65] text-fg-quiet">
                      {translatedText}
                    </span>
                  ) : (
                    <>
                      <span className="en font-serif leading-snug">
                        <HighlightedText text={cue.content} matchIndices={matches} />
                      </span>
                      {translation.viewMode === 'bilingual' && translatedText && (
                        <span
                          className={`zh row-in font-serif text-[13px] leading-[1.65] ${sizeStyle.translatedSecondary} ${
                            isActive ? 'text-fg-quiet' : 'text-fg-subtle'
                          }`}
                        >
                          {translatedText}
                        </span>
                      )}
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Bottom band: language label on left, export on right */}
      <div
        data-testid="transcript-bottom-band"
        className="flex shrink-0 items-center justify-between px-4 py-2 border-t border-transparent"
      >
        <span
          data-testid="transcript-bottom-label"
          className="text-[10px] uppercase tracking-[0.2em] font-serif text-fg-faint"
        >
          {bottomLabel}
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

      {selection && selectionPos && (
        <div
          className="fixed z-30 flex items-center gap-1 rounded-[4px] border border-[rgb(var(--vsub-accent-rgb)/0.18)] bg-panel p-1 shadow-lg"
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
            className="rounded-md px-2 py-0.5 text-control font-medium text-accent transition-colors hover:bg-accent-soft disabled:cursor-not-allowed disabled:text-fg-subtle disabled:hover:bg-transparent"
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
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-control text-fg-muted transition-colors hover:bg-surface-hover"
          >
            <CopyIcon className="h-3 w-3" />
            复制
          </button>
        </div>
      )}
    </div>
  );
}
