import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import type { VideoRef } from '@/core/transcript';
import { useConversations } from './useConversations';

const video: VideoRef = { tid: 'generic', vid: 'video-1' };

function conversation(id: string): Conversation {
  return {
    id,
    title: '新会话',
    scope: 'video',
    video,
    videoKey: 'generic\u0000video-1',
    createdAt: 1,
    updatedAt: 1,
    status: 'active',
    projectIds: [],
  };
}

function durableConversation(id: string, projectIds: string[]): Conversation {
  return {
    id,
    title: id,
    scope: 'video',
    video,
    videoKey: 'generic:video-1',
    createdAt: 1,
    updatedAt: 2,
    status: 'active',
    projectIds,
  };
}

type SendMsg = {
  type: string;
  conversationId?: string;
  patch?: { projectIds?: string[] };
  video?: VideoRef;
  videoKey?: string;
  title?: string;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Harness({
  saveHistory,
  onReady,
}: {
  saveHistory: boolean;
  onReady: (value: ReturnType<typeof useConversations>) => void;
}) {
  const value = useConversations(video, { saveHistory });
  onReady(value);
  return null;
}

function ToggleHarness({
  saveHistory,
  video: currentVideo,
  onReady,
}: {
  saveHistory: boolean | null;
  video: VideoRef | null;
  onReady: (value: ReturnType<typeof useConversations>) => void;
}) {
  const value = useConversations(currentVideo, saveHistory == null ? undefined : { saveHistory });
  onReady(value);
  return null;
}

function renderHook(saveHistory: boolean) {
  let current!: ReturnType<typeof useConversations>;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Harness saveHistory={saveHistory} onReady={(value) => (current = value)} />);
  });
  return { get current() { return current; }, renderer };
}

function installChrome() {
  const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>) => void>();
  const settings: Settings = {
    providers: [],
    activeProviderId: null,
    asr: { enabled: false, baseURL: '', apiKey: '', model: '', language: 'auto' as const },
    language: 'zh-CN',
    autoFetchOnLoad: false,
    theme: 'system',
    mcpServers: [],
    extraSites: [],
    chat: { saveHistory: true, autoTitle: true },
    subtitle: { bilingual: false, targetLang: 'zh-CN', fontSize: 'sm' },
    export: { defaultFormat: 'markdown', includeTimestamps: true },
    knowledgeBase: { autoIndex: false },
    quickPrompts: [],
  };
  const send = vi.fn(async (message: { type: string }) => {
    if (message.type === 'GET_CONVERSATIONS') return [];
    if (message.type === 'CREATE_CONVERSATION') return conversation('durable-1');
    throw new Error(`unexpected message ${message.type}`);
  });
  vi.stubGlobal('chrome', {
    storage: { local: { onChanged: { addListener: listeners.add.bind(listeners), removeListener: listeners.delete.bind(listeners) } } },
    runtime: { sendMessage: send },
  });
  return {
    send,
    emitSettings(next: boolean) {
      settings.chat.saveHistory = next;
      for (const listener of listeners) {
        listener({ settings: { oldValue: { chat: { saveHistory: !next } }, newValue: settings } });
      }
    },
  };
}

describe('useConversations executable message-flow behavior', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'temporary-1') });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shares one durable CREATE when direct actions race before the list settles', async () => {
    const chrome = installChrome();
    const hook = renderHook(true);

    let first!: Promise<Conversation | null>;
    let second!: Promise<Conversation | null>;
    await act(async () => {
      first = hook.current.ensureActive();
      second = hook.current.ensureActive();
      await Promise.all([first, second]);
    });

    expect(chrome.send.mock.calls.filter(([message]) => message.type === 'CREATE_CONVERSATION')).toHaveLength(1);
    expect(hook.current.activeId).toBe('durable-1');
  });

  it('startDraft stores nothing; the next message creates a new conversation instead of reusing the latest', async () => {
    const chrome = installChrome();
    chrome.send.mockImplementation((async (message: { type: string }) => {
      if (message.type === 'GET_CONVERSATIONS') return [conversation('old-1')];
      if (message.type === 'CREATE_CONVERSATION') return conversation('durable-new');
      throw new Error(`unexpected message ${message.type}`);
    }) as never);
    const hook = renderHook(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current.activeId).toBe('old-1');

    await act(async () => {
      hook.current.startDraft();
    });
    expect(hook.current.activeId).toBeNull();
    expect(chrome.send.mock.calls.filter(([m]) => m.type === 'CREATE_CONVERSATION')).toHaveLength(0);

    await act(async () => {
      await hook.current.ensureActive();
    });
    expect(chrome.send.mock.calls.filter(([m]) => m.type === 'CREATE_CONVERSATION')).toHaveLength(1);
    expect(hook.current.activeId).toBe('durable-new');
  });

  it('lists never show drafts, but the active draft stays resolvable', async () => {
    const chrome = installChrome();
    chrome.send.mockImplementation((async (message: { type: string }) => {
      if (message.type === 'GET_CONVERSATIONS') return [{ ...durableConversation('draft-1', []), draft: true }, durableConversation('real-1', [])];
      throw new Error(`unexpected message ${message.type}`);
    }) as never);
    const hook = renderHook(true);
    await act(async () => {
      await Promise.resolve();
    });

    // The newest real conversation is picked, never the draft.
    expect(hook.current.activeId).toBe('real-1');
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['real-1']);
    expect(hook.current.allConversations.map((c) => c.id)).toEqual(['draft-1', 'real-1']);

    await act(async () => {
      hook.current.select('draft-1');
    });
    expect(hook.current.activeConversation?.id).toBe('draft-1');
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['real-1']);
  });

  it('the first message after startDraft creates a draft record', async () => {
    const chrome = installChrome();
    const hook = renderHook(true);
    await act(async () => {
      hook.current.startDraft();
      await hook.current.ensureActive();
    });
    const create = chrome.send.mock.calls.find(([m]) => m.type === 'CREATE_CONVERSATION');
    expect(create?.[0]).toEqual(expect.objectContaining({ draft: true }));
  });

  it('keeps the temporary session when history is disabled and does not create durable history', async () => {
    const chrome = installChrome();
    const hook = renderHook(false);

    await act(async () => {
      await hook.current.ensureActive();
      await hook.current.create('另一个临时会话');
    });

    expect(chrome.send.mock.calls.filter(([message]) => message.type === 'CREATE_CONVERSATION')).toHaveLength(0);
    expect(hook.current.activeId).toBe('temporary-1');
    expect(hook.current.conversations[0]?.videoKey).toBe('generic:video-1');
  });

  it('compensates an in-flight ensure CREATE invalidated by true to false', async () => {
    let releaseCreate!: (conversation: Conversation) => void;
    const send = vi.fn((message: { type: string }) => {
      if (message.type === 'GET_CONVERSATIONS') return Promise.resolve([]);
      if (message.type === 'CREATE_CONVERSATION') return new Promise<Conversation>((resolve) => { releaseCreate = resolve; });
      if (message.type === 'DELETE_CONVERSATION') return Promise.resolve({ ok: true });
      return Promise.reject(new Error(`unexpected message ${message.type}`));
    });
    vi.stubGlobal('chrome', { storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } }, runtime: { sendMessage: send } });

    let current!: ReturnType<typeof useConversations>;
    let mode = true;
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ToggleHarness saveHistory={mode} video={video} onReady={(value) => (current = value)} />);
    });
    let ensure!: Promise<Conversation | null>;
    await act(async () => {
      ensure = current.ensureActive();
      await Promise.resolve();
    });
    mode = false;
    await act(async () => {
      renderer.update(<ToggleHarness saveHistory={mode} video={video} onReady={(value) => (current = value)} />);
      await Promise.resolve();
    });
    releaseCreate(conversation('stale-durable'));
    await act(async () => {
      await ensure;
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([message]) => message.type === 'DELETE_CONVERSATION')).toBe(true);
    renderer.unmount();
  });

  it('compensates an in-flight public CREATE invalidated by true to false', async () => {
    let releaseCreate!: (conversation: Conversation) => void;
    const send = vi.fn((message: { type: string }) => {
      if (message.type === 'CREATE_CONVERSATION') return new Promise<Conversation>((resolve) => { releaseCreate = resolve; });
      if (message.type === 'DELETE_CONVERSATION') return Promise.resolve({ ok: true });
      if (message.type === 'GET_CONVERSATIONS') return Promise.resolve([]);
      return Promise.reject(new Error(`unexpected message ${message.type}`));
    });
    vi.stubGlobal('chrome', { storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } }, runtime: { sendMessage: send } });

    let current!: ReturnType<typeof useConversations>;
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ToggleHarness saveHistory video={video} onReady={(value) => (current = value)} />);
    });
    let createResult!: Promise<Conversation | null>;
    await act(async () => {
      createResult = current.create('stale public create');
      await Promise.resolve();
    });
    await act(async () => {
      renderer.update(<ToggleHarness saveHistory={false} video={video} onReady={(value) => (current = value)} />);
      await Promise.resolve();
    });
    releaseCreate(conversation('stale-public'));
    await act(async () => {
      await createResult;
      await Promise.resolve();
    });
    expect(send.mock.calls.filter(([message]) => message.type === 'DELETE_CONVERSATION')).toHaveLength(1);
    renderer.unmount();
  });
});

describe('useConversations.setProjectIds durable scope replacement', () => {
  function renderWith(send: ReturnType<typeof vi.fn>, saveHistory: boolean) {
    vi.stubGlobal('chrome', {
      storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
      runtime: { sendMessage: send },
    });
    let current!: ReturnType<typeof useConversations>;
    let renderer!: ReactTestRenderer;
    let nextSaveHistory = saveHistory;
    let nextVideo: VideoRef | null = video;
    const element = () => (
      <ToggleHarness
        saveHistory={nextSaveHistory}
        video={nextVideo}
        onReady={(value) => (current = value)}
      />
    );
    act(() => {
      renderer = create(element());
    });
    return {
      get current() { return current; },
      update(nextSaveHistoryValue: boolean) {
        nextSaveHistory = nextSaveHistoryValue;
        act(() => { renderer.update(element()); });
      },
      updateVideo(nextVideoValue: VideoRef | null) {
        nextVideo = nextVideoValue;
        act(() => { renderer.update(element()); });
      },
      unmount: () => renderer.unmount(),
    };
  }

  beforeEach(() => {
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'temporary-1') });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts a new durable conversation with empty projectIds and replaces scope from the returned conversation', async () => {
    const created = durableConversation('new-1', []);
    const after = durableConversation('new-1', ['p1']);
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'CREATE_CONVERSATION') return created;
      if (message.type === 'UPDATE_CONVERSATION') return after;
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });

    let made!: Conversation | null;
    await act(async () => { made = await hook.current.create('会话'); });
    expect(made?.projectIds).toEqual([]);
    expect(hook.current.activeId).toBe('new-1');
    expect(hook.current.conversations.find((c) => c.id === 'new-1')?.projectIds).toEqual([]);

    await act(async () => { await hook.current.setProjectIds('new-1', ['p1']); });
    expect(hook.current.conversations.find((c) => c.id === 'new-1')?.projectIds).toEqual(['p1']);
    hook.unmount();
  });

  it('updates the local list only from the returned conversation and leaves other rows and activeId intact', async () => {
    const c1 = durableConversation('c1', []);
    const c2 = durableConversation('c2', []);
    const updated = durableConversation('c1', ['p1', 'p2']);
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [c1, c2];
      if (message.type === 'UPDATE_CONVERSATION') return updated;
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);

    let res!: Conversation | null;
    await act(async () => { res = await hook.current.setProjectIds('c1', ['p1', 'p2']); });

    const updateCall = send.mock.calls.map(([message]) => message).find((m) => m.type === 'UPDATE_CONVERSATION');
    expect(updateCall).toEqual({ type: 'UPDATE_CONVERSATION', conversationId: 'c1', patch: { projectIds: ['p1', 'p2'] } });
    expect(res).toEqual(updated);
    expect(hook.current.conversations.find((c) => c.id === 'c1')?.projectIds).toEqual(['p1', 'p2']);
    expect(hook.current.conversations.find((c) => c.id === 'c2')).toEqual(c2);
    expect(hook.current.activeId).toBe('c1');
    hook.unmount();
  });

  it('does not send any durable write and returns null for a temporary conversation', async () => {
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, false);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.activeId).toBe('temporary-1');

    let res!: Conversation | null;
    await act(async () => { res = await hook.current.setProjectIds('temporary-1', ['p1']); });

    expect(res).toBeNull();
    expect(send.mock.calls.some(([message]) => message.type === 'UPDATE_CONVERSATION')).toBe(false);
    expect(hook.current.conversations.find((c) => c.id === 'temporary-1')?.projectIds).toEqual([]);
    hook.unmount();
  });

  it('applies a late C1 scope response after selecting C2 without touching activeId or C2', async () => {
    const c1 = durableConversation('c1', []);
    const c2 = durableConversation('c2', []);
    const gate = deferred<Conversation>();
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [c1, c2];
      if (message.type === 'UPDATE_CONVERSATION') return gate.promise;
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.activeId).toBe('c1');

    let res!: Promise<Conversation | null>;
    act(() => { res = hook.current.setProjectIds('c1', ['p1']); });
    expect(send.mock.calls.some(([message]) => message.type === 'UPDATE_CONVERSATION')).toBe(true);

    act(() => { hook.current.select('c2'); });
    expect(hook.current.activeId).toBe('c2');

    let out!: Conversation | null;
    await act(async () => {
      gate.resolve(durableConversation('c1', ['p1']));
      out = await res;
    });

    expect(out?.projectIds).toEqual(['p1']);
    expect(hook.current.activeId).toBe('c2');
    expect(hook.current.conversations.find((c) => c.id === 'c1')?.projectIds).toEqual(['p1']);
    expect(hook.current.conversations.find((c) => c.id === 'c2')).toEqual(c2);
    hook.unmount();
  });

  it('drops a stale response after a lifecycle switch so it cannot resurrect or alter the obsolete list', async () => {
    const c1 = durableConversation('c1', []);
    const c2 = durableConversation('c2', []);
    const gate = deferred<Conversation>();
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [c1, c2];
      if (message.type === 'UPDATE_CONVERSATION') return gate.promise;
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['c1', 'c2']);

    let res!: Promise<Conversation | null>;
    act(() => { res = hook.current.setProjectIds('c1', ['p1']); });

    // Video/mode lifecycle change advances the generation while the write is in flight.
    hook.update(false);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['temporary-1']);

    let out!: Conversation | null;
    await act(async () => {
      gate.resolve(durableConversation('c1', ['p1']));
      out = await res;
      await Promise.resolve();
    });

    expect(out).toBeNull();
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['temporary-1']);
    expect(hook.current.conversations.some((c) => c.id === 'c1')).toBe(false);
    expect(hook.current.activeId).toBe('temporary-1');
    hook.unmount();
  });

  it('blocks a stale-video scope write while the next list is pending, then recovers normally', async () => {
    const otherVideo: VideoRef = { tid: 'generic', vid: 'video-2' };
    const c1: Conversation = {
      id: 'c1', title: 'c1', scope: 'video', video,
      videoKey: 'generic:video-1', createdAt: 1, updatedAt: 1, status: 'active', projectIds: ['old-scope'],
    };
    const c2: Conversation = {
      id: 'c2', title: 'c2', scope: 'video', video: otherVideo,
      videoKey: 'generic:video-2', createdAt: 1, updatedAt: 1, status: 'active', projectIds: [],
    };
    const listGate = deferred<Conversation[]>();
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        return message.videoKey === 'generic:video-2' ? listGate.promise : [c1];
      }
      if (message.type === 'UPDATE_CONVERSATION') {
        return { ...c2, projectIds: message.patch?.projectIds ?? c2.projectIds, updatedAt: 2 };
      }
      throw new Error(`unexpected message ${message.type}`);
    });
    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });

    // C1 is the active, scope-carrying conversation for video-1.
    expect(hook.current.activeConversation?.id).toBe('c1');
    expect(hook.current.activeConversation?.projectIds).toEqual(['old-scope']);

    // Switch to video-2; its GET_CONVERSATIONS is still pending.
    hook.updateVideo(otherVideo);
    await act(async () => { await Promise.resolve(); });

    // The stale C1 is not usable and a scope write against it must not persist.
    expect(hook.current.activeConversation).toBeNull();
    let res!: Conversation | null;
    await act(async () => { res = await hook.current.setProjectIds('c1', ['p1']); });
    expect(res).toBeNull();
    expect(send.mock.calls.some(([message]) => message.type === 'UPDATE_CONVERSATION')).toBe(false);

    // Resolve the video-2 list -> normal behavior returns for the new lifecycle.
    await act(async () => {
      listGate.resolve([c2]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.activeConversation?.id).toBe('c2');
    expect(hook.current.conversations.map((c) => c.id)).toEqual(['c2']);

    await act(async () => { await hook.current.setProjectIds('c2', ['p1']); });
    expect(hook.current.conversations.find((c) => c.id === 'c2')?.projectIds).toEqual(['p1']);
    expect(send.mock.calls.some(([message]) => message.type === 'UPDATE_CONVERSATION')).toBe(true);
    hook.unmount();
  });

  it('retains and resolves durable scoped conversation when video is null (no-video page)', async () => {
    const cScoped: Conversation = {
      id: 'c-global-1',
      title: '项目知识库会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['p1', 'p2'],
    };
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        expect(message.videoKey).toBeUndefined();
        return [cScoped];
      }
      throw new Error(`unexpected message ${message.type}`);
    });
    vi.stubGlobal('chrome', {
      storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
      runtime: { sendMessage: send },
    });

    let current!: ReturnType<typeof useConversations>;
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ToggleHarness saveHistory video={null} onReady={(value) => (current = value)} />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    expect(current.activeConversation?.id).toBe('c-global-1');
    expect(current.activeConversation?.projectIds).toEqual(['p1', 'p2']);
    expect(current.conversations.map((c) => c.id)).toEqual(['c-global-1']);

    let ensured!: Conversation | null;
    await act(async () => {
      ensured = await current.ensureActive();
    });
    expect(ensured?.id).toBe('c-global-1');
    expect(ensured?.projectIds).toEqual(['p1', 'p2']);
    renderer.unmount();
  });

  it('allows creating, selecting and setting project scope for a durable conversation on a no-video page', async () => {
    const created: Conversation = {
      id: 'c-created-1',
      title: '新会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: [],
    };
    const scoped: Conversation = {
      ...created,
      projectIds: ['proj-a'],
      updatedAt: 2,
    };
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'CREATE_CONVERSATION') {
        expect(message.video).toBeUndefined();
        return created;
      }
      if (message.type === 'UPDATE_CONVERSATION') {
        expect(message.conversationId).toBe('c-created-1');
        expect(message.patch?.projectIds).toEqual(['proj-a']);
        return scoped;
      }
      throw new Error(`unexpected message ${message.type}`);
    });
    vi.stubGlobal('chrome', {
      storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
      runtime: { sendMessage: send },
    });

    let current!: ReturnType<typeof useConversations>;
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ToggleHarness saveHistory video={null} onReady={(value) => (current = value)} />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    let newConv!: Conversation | null;
    await act(async () => {
      newConv = await current.create('新会话');
    });
    expect(newConv?.id).toBe('c-created-1');
    expect(current.activeConversation?.id).toBe('c-created-1');
    expect(current.activeConversation?.projectIds).toEqual([]);

    let updatedConv!: Conversation | null;
    await act(async () => {
      updatedConv = await current.setProjectIds('c-created-1', ['proj-a']);
    });
    expect(updatedConv?.projectIds).toEqual(['proj-a']);
    expect(current.activeConversation?.projectIds).toEqual(['proj-a']);
    renderer.unmount();
  });

  it('retains existing video+project conversation when navigating from video to no-video', async () => {
    const cVideoScoped: Conversation = {
      id: 'c-video-scoped',
      title: '视频加项目会话',
      scope: 'video',
      video,
      videoKey: 'generic:video-1',
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['p1'],
    };
    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        // When videoKey is provided, returns video-scoped list; when undefined, returns all
        return [cVideoScoped];
      }
      throw new Error(`unexpected message ${message.type}`);
    });

    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.activeConversation?.id).toBe('c-video-scoped');

    // Navigate to no-video page
    hook.updateVideo(null);
    await act(async () => { await Promise.resolve(); });

    // The conversation is retained and resolves to activeConversation
    expect(hook.current.activeConversation?.id).toBe('c-video-scoped');
    expect(hook.current.activeConversation?.projectIds).toEqual(['p1']);
    hook.unmount();
  });
});

describe('useConversations.refresh result contract', () => {
  function renderWith(send: ReturnType<typeof vi.fn>, saveHistory: boolean | null, initialVideo: VideoRef | null = video) {
    vi.stubGlobal('chrome', {
      storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
      runtime: { sendMessage: send },
    });
    let current!: ReturnType<typeof useConversations>;
    let renderer!: ReactTestRenderer;
    let nextSaveHistory = saveHistory;
    let nextVideo: VideoRef | null = initialVideo;
    const element = () => (
      <ToggleHarness
        saveHistory={nextSaveHistory}
        video={nextVideo}
        onReady={(value) => (current = value)}
      />
    );
    act(() => {
      renderer = create(element());
    });
    return {
      get current() { return current; },
      update(nextSaveHistoryValue: boolean | null, nextVideoValue?: VideoRef | null) {
        nextSaveHistory = nextSaveHistoryValue;
        if (nextVideoValue !== undefined) {
          nextVideo = nextVideoValue;
        }
        act(() => { renderer.update(element()); });
      },
      updateVideo(nextVideoValue: VideoRef | null) {
        nextVideo = nextVideoValue;
        act(() => { renderer.update(element()); });
      },
      unmount: () => renderer.unmount(),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('resolves the returned durable list and matches updated hook state', async () => {
    const conv1 = durableConversation('c-1', []);
    const conv2 = durableConversation('c-2', ['p1']);
    let durableList: Conversation[] = [conv1];

    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        return durableList;
      }
      throw new Error(`unexpected message ${message.type}`);
    });

    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations).toEqual([conv1]);

    // Backend state adds conv2
    durableList = [conv1, conv2];

    let refreshedList!: Conversation[] | null;
    await act(async () => {
      refreshedList = await hook.current.refresh();
    });

    expect(refreshedList).toEqual([conv1, conv2]);
    expect(hook.current.conversations).toEqual([conv1, conv2]);
    hook.unmount();
  });

  it('returns null on error without modifying existing state', async () => {
    const conv1 = durableConversation('c-1', []);
    let shouldFail = false;

    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        if (shouldFail) throw new Error('Database read failed');
        return [conv1];
      }
      throw new Error(`unexpected message ${message.type}`);
    });

    const hook = renderWith(send, true);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations).toEqual([conv1]);

    // Next refresh fails
    shouldFail = true;
    let refreshedList!: Conversation[] | null;
    await act(async () => {
      refreshedList = await hook.current.refresh();
    });

    expect(refreshedList).toBeNull();
    expect(hook.current.conversations).toEqual([conv1]);
    hook.unmount();
  });

  it('returns null for non-durable mode (saveHistory: false)', async () => {
    const send = vi.fn(async () => []);
    const hook = renderWith(send, false);
    await act(async () => { await Promise.resolve(); });

    let refreshedList!: Conversation[] | null;
    await act(async () => {
      refreshedList = await hook.current.refresh();
    });

    expect(refreshedList).toBeNull();
    hook.unmount();
  });

  it('returns null and does not revive state if refresh became stale due to toggle', async () => {
    const conv1 = durableConversation('c-1', []);
    const gate = deferred<Conversation[]>();

    const send = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        return gate.promise;
      }
      throw new Error(`unexpected message ${message.type}`);
    });

    const hook = renderWith(send, true);

    // Initial load settles
    gate.resolve([conv1]);
    await act(async () => { await Promise.resolve(); });
    expect(hook.current.conversations).toEqual([conv1]);

    // Now start a refresh that will hang
    const refreshGate = deferred<Conversation[]>();
    const secondSend = vi.fn(async (message: SendMsg) => {
      if (message.type === 'GET_CONVERSATIONS') {
        return refreshGate.promise;
      }
      throw new Error(`unexpected message ${message.type}`);
    });
    vi.stubGlobal('chrome', {
      storage: { local: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
      runtime: { sendMessage: secondSend },
    });

    let refreshPromise!: Promise<Conversation[] | null>;
    act(() => {
      refreshPromise = hook.current.refresh();
    });

    // Toggle history to false while refresh is in flight
    hook.update(false);
    expect(hook.current.conversations[0]?.title).toBe('新会话');

    // Late resolution of the stale durable list
    const staleList = [conv1, durableConversation('c-late', [])];
    await act(async () => {
      refreshGate.resolve(staleList);
    });

    const result = await refreshPromise;
    expect(result).toBeNull();

    // Must NOT revive the durable list into the temporary conversations state
    expect(hook.current.conversations[0]?.title).toBe('新会话');
    expect(hook.current.conversations.some((c) => c.id === 'c-late')).toBe(false);
    hook.unmount();
  });

  describe('hasLoadedConversations lifecycle flag contract', () => {
    it('manages flag across durable, temporary, pending, video switch, and errors', async () => {
      let resolveConversations!: (val: Conversation[]) => void;
      let rejectConversations!: (err: unknown) => void;

      const send = vi.fn(async (message: SendMsg) => {
        if (message.type === 'GET_CONVERSATIONS') {
          return new Promise<Conversation[]>((resolve, reject) => {
            resolveConversations = resolve;
            rejectConversations = reject;
          });
        }
        throw new Error(`unexpected message ${message.type}`);
      });

      // 1. Initial durable mount: pending -> false
      const hook = renderWith(send, true, { tid: 'youtube', vid: 'v-1' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // 2. Settle with empty array: becomes true
      await act(async () => {
        resolveConversations([]);
        await Promise.resolve();
      });
      expect(hook.current.hasLoadedConversations).toBe(true);

      // 3. Switch video v-1 -> v-2: synchronously resets to false
      hook.update(true, { tid: 'youtube', vid: 'v-2' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // 4. If v-2 fetch rejects: remains false
      await act(async () => {
        rejectConversations(new Error('Fetch failed'));
        await Promise.resolve();
      });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // 5. Subsequent refresh resolves for v-2: becomes true
      let refreshPromise!: Promise<Conversation[] | null>;
      act(() => {
        refreshPromise = hook.current.refresh();
      });
      expect(hook.current.hasLoadedConversations).toBe(false);
      await act(async () => {
        resolveConversations([durableConversation('c-v2', [])]);
        await refreshPromise;
      });
      expect(hook.current.hasLoadedConversations).toBe(true);

      // 6. durable -> temporary (saveHistory: false): synchronously false
      hook.update(false, { tid: 'youtube', vid: 'v-2' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // 7. durable -> pending (saveHistory: null): false
      hook.update(null, { tid: 'youtube', vid: 'v-2' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      hook.unmount();
    });

    it('does not set hasLoadedConversations if response arrives after lifecycle became stale', async () => {
      const gate1 = deferred<Conversation[]>();
      const gate2 = deferred<Conversation[]>();
      let callCount = 0;

      const send = vi.fn(async (message: SendMsg) => {
        if (message.type === 'GET_CONVERSATIONS') {
          callCount++;
          if (callCount === 1) return gate1.promise;
          return gate2.promise;
        }
        throw new Error(`unexpected message ${message.type}`);
      });

      const hook = renderWith(send, true, { tid: 'youtube', vid: 'v-1' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // Video switches while v-1 fetch is still in flight (triggers call 2 for v-2)
      hook.update(true, { tid: 'youtube', vid: 'v-2' });
      expect(hook.current.hasLoadedConversations).toBe(false);

      // v-1 fetch resolves late
      await act(async () => {
        gate1.resolve([durableConversation('c-stale', [])]);
        await Promise.resolve();
      });

      // Late response from v-1 must NOT set flag to true for v-2 lifecycle
      expect(hook.current.hasLoadedConversations).toBe(false);

      // Now v-2 fetch resolves
      await act(async () => {
        gate2.resolve([durableConversation('c-v2', [])]);
        await Promise.resolve();
      });

      // Now v-2 lifecycle has loaded
      expect(hook.current.hasLoadedConversations).toBe(true);

      hook.unmount();
    });
  });
});
