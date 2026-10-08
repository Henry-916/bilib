import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { send, type Conversation } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoRef } from '@/core/transcript';

export type ConversationPersistenceOperation =
  | 'CREATE_CONVERSATION'
  | 'UPDATE_CONVERSATION'
  | 'DELETE_CONVERSATION';

/** History-disabled sessions must never write any conversation mutation. */
export function shouldPersistConversationOperation(
  saveHistory: boolean | null,
  _operation: ConversationPersistenceOperation,
): boolean {
  return saveHistory === true;
}

interface DurableListRequest {
  key: string;
  promise: Promise<Conversation[]>;
}

function makeTemporaryConversation(video: VideoRef | null, videoKey: string | undefined, title: string) {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title,
    scope: video ? ('video' as const) : ('global' as const),
    video,
    videoKey: videoKey ?? null,
    createdAt: now,
    updatedAt: now,
    status: 'active' as const,
    projectIds: [],
  } satisfies Conversation;
}

/**
 * Conversation state for the side panel.
 *
 * `ensureActive` is deliberately separate from `create`: it is the gate used
 * by chat actions. A direct first interaction can arrive before the initial
 * conversation list has loaded, so all such actions share one list/create
 * promise and receive the same durable session.
 */
export function useConversations(
  videoRef: VideoRef | null,
  options?: boolean | { saveHistory?: boolean },
) {
  const configuredSaveHistory =
    typeof options === 'boolean' ? options : options?.saveHistory;
  const saveHistory = configuredSaveHistory ?? null;

  // VideoInfo is refreshed by useVideoState, so keep the ref stable based on
  // its identity fields rather than on the whole object.
  const stableVideo = useMemo<VideoRef | null>(
    () => (videoRef ? { tid: videoRef.tid, vid: videoRef.vid } : null),
    [videoRef?.tid, videoRef?.vid],
  );
  const vKey = stableVideo ? makeVideoKey(stableVideo) : undefined;

  // Every stored record, drafts included; lists read the draft-free view below.
  const [records, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasLoadedConversations, setHasLoadedConversations] = useState(false);

  // Refs make the async guards independent of which render created the
  // promise. This is what prevents a CREATE that started under true from
  // selecting a durable session after the user has switched history off.
  const saveHistoryRef = useRef<boolean | null>(saveHistory);
  const stableVideoRef = useRef<VideoRef | null>(stableVideo);
  const videoKeyRef = useRef<string | undefined>(vKey);
  const conversationsRef = useRef(records);
  const activeIdRef = useRef(activeId);
  const temporaryIdsRef = useRef(new Set<string>());
  const durableListRef = useRef<DurableListRequest | null>(null);
  const ensureRef = useRef<{ key: string; promise: Promise<Conversation | null> } | null>(null);
  // "新建会话" only opens a draft: no record exists until the first message,
  // when ensureActive creates it instead of reusing the latest conversation.
  const draftRef = useRef(false);
  const lifecycleKey = `${saveHistory == null ? 'pending' : saveHistory ? 'durable' : 'temporary'}:${vKey ?? ''}`;
  const lifecycleKeyRef = useRef(lifecycleKey);
  const generationRef = useRef(0);

  // Invalidate asynchronous work and reset hasLoadedConversations during render,
  // before effects for the new mode/video have a chance to run.
  const [prevLifecycleKey, setPrevLifecycleKey] = useState(lifecycleKey);
  if (prevLifecycleKey !== lifecycleKey) {
    setPrevLifecycleKey(lifecycleKey);
    setHasLoadedConversations(false);
  }

  if (lifecycleKeyRef.current !== lifecycleKey) {
    lifecycleKeyRef.current = lifecycleKey;
    generationRef.current += 1;
    durableListRef.current = null;
    ensureRef.current = null;
    draftRef.current = false;
  }

  saveHistoryRef.current = saveHistory;
  stableVideoRef.current = stableVideo;
  videoKeyRef.current = vKey;
  conversationsRef.current = records;
  activeIdRef.current = activeId;

  const getDurableList = useCallback((key: string, videoKey: string | undefined) => {
    const previous = durableListRef.current;
    if (previous?.key === key) return previous.promise;

    const promise = send({ type: 'GET_CONVERSATIONS', videoKey });
    const request: DurableListRequest = { key, promise };
    durableListRef.current = request;
    void promise.then(
      () => {
        if (durableListRef.current === request) durableListRef.current = null;
      },
      () => {
        if (durableListRef.current === request) durableListRef.current = null;
      },
    );
    return promise;
  }, []);

  const compensateCreate = useCallback(async (id: string) => {
    try {
      await send({ type: 'DELETE_CONVERSATION', conversationId: id });
    } catch (error) {
      console.error('[vsub] failed to compensate stale conversation', error);
    }
  }, []);

  const createDurable = useCallback(
    async (
      video: VideoRef | null,
      title: string,
      generation: number,
      expectedVideoKey: string | undefined,
      draft = false,
    ): Promise<Conversation | null> => {
      const created = await send({
        type: 'CREATE_CONVERSATION',
        video: video ?? undefined,
        title,
        ...(draft ? { draft: true } : {}),
      });
      const stillCurrent =
        generationRef.current === generation &&
        saveHistoryRef.current === true &&
        videoKeyRef.current === expectedVideoKey &&
        stableVideoRef.current?.tid === video?.tid &&
        stableVideoRef.current?.vid === video?.vid;
      if (!stillCurrent) {
        await compensateCreate(created.id);
        return null;
      }
      return created;
    },
    [compensateCreate],
  );

  const loadDurable = useCallback(
    async (isCurrent: () => boolean = () => true): Promise<Conversation[] | null> => {
      if (saveHistory !== true) return null;
      const operationGeneration = generationRef.current;

      const listKey = vKey ?? '__all__';
      setLoading(true);
      try {
        const list = await getDurableList(listKey, vKey);
        if (
          !isCurrent() ||
          generationRef.current !== operationGeneration ||
          saveHistoryRef.current !== true
        ) {
          return null;
        }
        conversationsRef.current = list;
        setConversations(list);
        if (saveHistoryRef.current === true) {
          setHasLoadedConversations(true);
        }
        setActiveId((previous) => {
          if (draftRef.current) return null;
          if (
            previous &&
            !temporaryIdsRef.current.has(previous) &&
            list.some((conversation) => conversation.id === previous)
          ) {
            return previous;
          }
          return list.find((conversation) => !conversation.draft)?.id ?? null;
        });
        temporaryIdsRef.current.clear();
        return list;
      } catch (error) {
        if (isCurrent() && generationRef.current === operationGeneration) {
          console.error('[vsub] failed to load conversations', error);
        }
        return null;
      } finally {
        if (isCurrent() && generationRef.current === operationGeneration) setLoading(false);
      }
    },
    [getDurableList, saveHistory, vKey],
  );

  useEffect(() => {
    if (saveHistory == null) {
      setConversations([]);
      setActiveId(null);
      setLoading(false);
      return;
    }

    let cancelled = false;

    if (saveHistory === false) {
      // These sessions intentionally exist only in React state. In particular,
      // do not replace `video`/`videoKey` with a made-up `videos` field: useChat
      // uses the session id while the conversation drawer uses Conversation.
      const temporary = makeTemporaryConversation(stableVideo, vKey, '新会话');
      temporaryIdsRef.current = new Set([temporary.id]);
      conversationsRef.current = [temporary];
      activeIdRef.current = temporary.id;
      setConversations([temporary]);
      setActiveId(temporary.id);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    void loadDurable(() => !cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadDurable, saveHistory, stableVideo, vKey]);

  const createTemporary = useCallback((title: string) => {
    const temporary = makeTemporaryConversation(
      stableVideoRef.current,
      videoKeyRef.current,
      title,
    );
    temporaryIdsRef.current.add(temporary.id);
    conversationsRef.current = [temporary, ...conversationsRef.current];
    activeIdRef.current = temporary.id;
    setConversations((previous) => [temporary, ...previous]);
    setActiveId(temporary.id);
    return temporary;
  }, []);

  const ensureActive = useCallback(async (): Promise<Conversation | null> => {
    if (saveHistoryRef.current == null) return null;

    if (saveHistoryRef.current !== true) {
      const current = conversationsRef.current.find(
        (conversation) => conversation.id === activeIdRef.current,
      );
      if (current && temporaryIdsRef.current.has(current.id)) return current;
      return createTemporary('新会话');
    }

    const video = stableVideoRef.current;
    const videoKey = videoKeyRef.current;

    const current = conversationsRef.current.find(
      (conversation) => conversation.id === activeIdRef.current,
    );
    if (
      current &&
      !temporaryIdsRef.current.has(current.id) &&
      (!videoKey || current.videoKey === videoKey)
    ) {
      return current;
    }

    const ensureKey = videoKey ?? '__all__';
    const ensureGeneration = generationRef.current;
    const previous = ensureRef.current;
    if (previous?.key === ensureKey) return previous.promise;

    const promise = (async () => {
      const list = await getDurableList(ensureKey, videoKey);
      if (
        generationRef.current !== ensureGeneration ||
        saveHistoryRef.current !== true ||
        videoKeyRef.current !== videoKey ||
        (videoKey != null && stableVideoRef.current == null)
      ) {
        return null;
      }

      const startingDraft = draftRef.current && video != null && videoKey != null;
      let selected = startingDraft
        ? undefined
        : (list.find((c) => c.id === activeIdRef.current) ?? list.find((c) => !c.draft));
      if (!selected) {
        if (!video || !videoKey) return null;
        // Check immediately before CREATE as well as after GET. A settings
        // change can happen while the list request is in flight.
        if (
          generationRef.current !== ensureGeneration ||
          saveHistoryRef.current !== true ||
          videoKeyRef.current !== ensureKey
        ) return null;
        const created = await createDurable(
          stableVideoRef.current,
          '新会话',
          ensureGeneration,
          ensureKey,
          true,
        );
        if (!created) return null;
        selected = created;
        if (startingDraft) draftRef.current = false;
      }

      if (
        generationRef.current !== ensureGeneration ||
        saveHistoryRef.current !== true ||
        videoKeyRef.current !== videoKey ||
        (videoKey != null && stableVideoRef.current == null)
      ) {
        return null;
      }

      const nextList = list.some((conversation) => conversation.id === selected!.id)
        ? list
        : [selected!, ...list];
      temporaryIdsRef.current.clear();
      conversationsRef.current = nextList;
      activeIdRef.current = selected!.id;
      setConversations(nextList);
      setActiveId(selected!.id);
      return selected!;
    })();

    const request = { key: ensureKey, promise };
    ensureRef.current = request;
    void promise.then(
      () => {
        if (ensureRef.current === request) ensureRef.current = null;
      },
      () => {
        if (ensureRef.current === request) ensureRef.current = null;
      },
    );
    return promise;
  }, [createDurable, createTemporary, getDurableList]);

  const refresh = useCallback((): Promise<Conversation[] | null> => loadDurable(), [loadDurable]);

  // The worker names a conversation after its first exchange, a moment after
  // the answer finishes; pick the new title up without a manual refresh.
  useEffect(() => {
    const onMessage = chrome.runtime?.onMessage;
    if (!onMessage?.addListener) return;
    const listener = (message: unknown) => {
      if ((message as { type?: unknown } | null)?.type === 'CONVERSATION_UPDATED') {
        void loadDurable();
      }
    };
    onMessage.addListener(listener);
    return () => onMessage.removeListener?.(listener);
  }, [loadDurable]);

  const create = useCallback(
    async (title?: string) => {
      const nextTitle = title?.trim() || '新会话';

      if (saveHistoryRef.current !== true) return createTemporary(nextTitle);

      const video = stableVideoRef.current;
      const videoKey = videoKeyRef.current;
      const generation = generationRef.current;
      const created = await createDurable(video, nextTitle, generation, videoKey);
      if (!created) return null;

      // Do not let a request that crossed the toggle boundary resurrect a
      // durable session in the temporary-only UI.
      if (
        generationRef.current === generation &&
        saveHistoryRef.current === true &&
        videoKeyRef.current === videoKey &&
        stableVideoRef.current?.tid === video?.tid &&
        stableVideoRef.current?.vid === video?.vid
      ) {
        temporaryIdsRef.current.delete(created.id);
        conversationsRef.current = [created, ...conversationsRef.current];
        setConversations((previous) => [created, ...previous]);
        activeIdRef.current = created.id;
        setActiveId(created.id);
      }
      return created;
    },
    [createDurable, createTemporary],
  );

  const rename = useCallback(async (id: string, newTitle: string) => {
    const title = newTitle.trim();
    if (!title) return;

    if (
      saveHistoryRef.current !== true ||
      temporaryIdsRef.current.has(id)
    ) {
      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id === id ? { ...conversation, title, updatedAt: Date.now() } : conversation,
        ),
      );
      return;
    }

    const updated = await send({
      type: 'UPDATE_CONVERSATION',
      conversationId: id,
      patch: { title },
    });
    if (updated) {
      conversationsRef.current = conversationsRef.current.map((conversation) =>
        conversation.id === id ? updated : conversation,
      );
      setConversations(conversationsRef.current);
    }
  }, []);

  /**
   * Replace a durable conversation's complete project scope.
   *
   * The local list is only ever updated from the `Conversation` the worker
   * returns—there is no optimistic durable mutation. The scope is never made
   * durable for a temporary session, while history saving is off, or for a
   * conversation that is not part of the *current* video lifecycle, so those
   * calls return null without a side effect. A conversation is treated as
   * belonging to a previous lifecycle whenever its stored `videoKey` differs
   * from the active lifecycle key: a video switch advances `videoKeyRef`
   * synchronously during render, but the previous video's durable list can
   * still linger in `conversations` state until the next
   * `GET_CONVERSATIONS` settles, so the `videoKey` comparison (not list
   * membership alone) is what blocks a stale write. A response that lands
   * after a video/mode switch is additionally dropped so it cannot resurrect an
   * obsolete list. Selecting a different conversation within the same video
   * (C1 -> C2) does not change the lifecycle key or generation, so a late C1
   * reply is still applied by id while leaving `activeId` and C2 untouched.
   */
  const setProjectIds = useCallback(
    async (conversationId: string, projectIds: string[]): Promise<Conversation | null> => {
      if (saveHistoryRef.current !== true) return null;
      if (temporaryIdsRef.current.has(conversationId)) return null;
      const target = conversationsRef.current.find(
        (conversation) => conversation.id === conversationId,
      );
      // Synchronously block any conversation that is absent from the current
      // list or belongs to a different (stale) video lifecycle before sending.
      if (!target || (videoKeyRef.current && (target.videoKey ?? null) !== videoKeyRef.current)) {
        return null;
      }

      const generation = generationRef.current;
      const expectedVideoKey = videoKeyRef.current;

      const updated = await send({
        type: 'UPDATE_CONVERSATION',
        conversationId,
        patch: { projectIds },
      });
      if (!updated) return null;

      // A video/mode switch during the write advanced the lifecycle generation
      // (or flipped save-history off); this response belongs to a list the new
      // lifecycle already replaced and must never repopulate it.
      if (generationRef.current !== generation) return null;
      if (saveHistoryRef.current !== true) return null;
      if (videoKeyRef.current !== expectedVideoKey) return null;
      // The conversation may have been deleted while the write was in flight;
      // only ever update an existing entry by id, and never touch `activeId`.
      if (!conversationsRef.current.some((conversation) => conversation.id === updated.id)) {
        return null;
      }

      conversationsRef.current = conversationsRef.current.map((conversation) =>
        conversation.id === updated.id ? updated : conversation,
      );
      setConversations(conversationsRef.current);
      return updated;
    },
    [],
  );

  const remove = useCallback(async (id: string) => {
    if (
      saveHistoryRef.current === true &&
      !temporaryIdsRef.current.has(id)
    ) {
      await send({ type: 'DELETE_CONVERSATION', conversationId: id });
    }

    const next = conversationsRef.current.filter((conversation) => conversation.id !== id);
    conversationsRef.current = next;
    const nextActive = activeIdRef.current === id ? next[0]?.id ?? null : activeIdRef.current;
    activeIdRef.current = nextActive;
    temporaryIdsRef.current.delete(id);
    setConversations(next);
    setActiveId(nextActive);
  }, []);

  // Expose only an active conversation that is valid for the current video
  // lifecycle. After a video switch the previous video's durable list can stay
  // in `conversations` state until the next GET settles, and a video/mode
  // switch can leave `activeId` pointing at a stale session; gating on the
  // active lifecycle key makes `activeConversation` null for that window so the
  // side panel never edits or trusts a stale conversation. Temporary sessions
  // always carry the current key, so they are unaffected.
  const activeConversation = useMemo(() => {
    const found = records.find((conversation) => conversation.id === activeId) ?? null;
    if (!found) return null;
    if (!vKey) return found;
    return (found.videoKey ?? null) === vKey ? found : null;
  }, [records, activeId, vKey]);

  const select = useCallback((id: string | null) => {
    draftRef.current = false;
    setActiveId(id);
  }, []);

  /** Clears the selection so the next message starts a new conversation. */
  const startDraft = useCallback(() => {
    if (saveHistoryRef.current !== true) {
      createTemporary('新会话');
      return;
    }
    draftRef.current = true;
    ensureRef.current = null;
    activeIdRef.current = null;
    setActiveId(null);
  }, [createTemporary]);

  const conversations = useMemo(() => records.filter((conversation) => !conversation.draft), [records]);

  return {
    /** Real conversations only — what every list shows. */
    conversations,
    /** Every record, including drafts whose first exchange has not succeeded. */
    allConversations: records,
    activeId,
    activeConversation,
    loading,
    hasLoadedConversations,
    saveHistory,
    select,
    startDraft,
    create,
    ensureActive,
    rename,
    setProjectIds,
    remove,
    refresh,
  };
}
