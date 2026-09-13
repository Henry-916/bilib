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
  saveHistory: boolean;
  video: VideoRef;
  onReady: (value: ReturnType<typeof useConversations>) => void;
}) {
  const value = useConversations(currentVideo, { saveHistory });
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
