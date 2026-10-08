import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type {
  Conversation,
  Project,
  ProjectKnowledgeItem,
  WorkspaceSearchKnowledgeHit,
  WorkspaceSearchResult,
} from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import { Workspace } from './Workspace';

type Message = { type: string; [key: string]: unknown };

function byTestId(root: ReactTestInstance, id: string): ReactTestInstance {
  return root.findByProps({ 'data-testid': id });
}
function allByTestId(root: ReactTestInstance, id: string): ReactTestInstance[] {
  return root.findAll((node) => node.props['data-testid'] === id && typeof node.type === 'string');
}
function text(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const projectA: Project = { id: 'p-a', name: '项目A', createdAt: 1, updatedAt: 3 };
const projectB: Project = { id: 'p-b', name: '项目B', createdAt: 1, updatedAt: 2 };

function source(vid: string, part: number, title: string): Source {
  return {
    id: `source:video:bilibili:${vid}`,
    type: 'video',
    canonicalKey: `video:bilibili:${vid}`,
    title,
    url: `https://www.bilibili.com/video/${vid.split('_')[0]}?p=${part}`,
    video: { tid: 'bilibili', vid },
    createdAt: 1,
    updatedAt: 1,
  };
}
const srcA = source('BV1alpha', 1, 'Alpha 视频');
const srcShared = source('BV1shared_2', 2, 'Shared 视频 P2');

function reference(src: Source, chunkId: string, fromMs: number): MessageReference {
  return {
    id: `knowledge:${chunkId}`,
    kind: 'video',
    sourceId: src.id,
    video: src.video,
    chunkId,
    title: src.title,
    url: src.url,
    fromMs,
    toMs: fromMs + 5000,
  };
}

const sharedChunkId = 'doc_bilibili:BV1shared_2_chunk_0';

describe('Workspace unified search (P9B)', () => {
  let projects: Project[];
  let owners: Record<string, Project[]>;
  let conversations: Conversation[];
  let chunkAvailable: boolean;
  let searchImpl: (message: Message) => Promise<WorkspaceSearchResult>;
  let overrides: Record<string, (message: Message) => unknown>;
  let sendMock: ReturnType<typeof vi.fn>;
  let tabsCreate: ReturnType<typeof vi.fn>;

  function results(query: string): WorkspaceSearchResult {
    const knowledge: WorkspaceSearchKnowledgeHit[] = [
      {
        chunkId: sharedChunkId,
        sourceId: srcShared.id,
        sourceTitle: srcShared.title,
        content: 'shared knowledge',
        fromMs: 125_500,
        toMs: 130_500,
        score: 3,
        projects: [{ id: 'p-a', name: '项目A' }, { id: 'p-b', name: '项目B' }],
        reference: reference(srcShared, sharedChunkId, 125_500),
      },
    ];
    return {
      ok: true,
      query,
      projects: projects.map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt })),
      sources: [
        { id: srcA.id, title: srcA.title, url: srcA.url, video: srcA.video, projects: [{ id: 'p-a', name: '项目A' }] },
        {
          id: srcShared.id,
          title: srcShared.title,
          url: srcShared.url,
          video: srcShared.video,
          projects: [{ id: 'p-a', name: '项目A' }, { id: 'p-b', name: '项目B' }],
        },
      ],
      conversations: conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, projects: [] })),
      knowledge,
    };
  }

  beforeEach(() => {
    projects = [projectA, projectB];
    owners = { [srcA.id]: [projectA], [srcShared.id]: [projectA, projectB] };
    conversations = [
      { id: 'c-1', title: '复习会话', scope: 'global', video: null, videoKey: null, projectIds: ['p-a'], status: 'active', createdAt: 1, updatedAt: 5 },
    ];
    chunkAvailable = true;
    overrides = {};
    searchImpl = async (message) => results(String(message.query));
    sendMock = vi.fn(async (message: Message) => {
      const override = overrides[message.type];
      if (override) return override(message);
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return projects;
        case 'GET_PROJECT':
          return projects.find((p) => p.id === message.projectId) ?? null;
        case 'GET_CONVERSATIONS':
          return conversations;
        case 'GET_CONVERSATION':
          return conversations.find((c) => c.id === message.conversationId) ?? null;
        case 'GET_CONVERSATION_MESSAGES':
          return [];
        case 'GET_PROJECT_SOURCES':
          return Object.entries(owners)
            .filter(([, list]) => list.some((p) => p.id === message.projectId))
            .map(([id]) => (id === srcA.id ? srcA : srcShared));
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          return { ok: true, projectId: message.projectId, sources: [], summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 } };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: [] };
        case 'GET_SOURCE_PROJECTS':
          return owners[String(message.sourceId)] ?? [];
        case 'GET_SOURCE_KNOWLEDGE_CHUNKS': {
          const inProject = (owners[String(message.sourceId)] ?? []).some((p) => p.id === message.projectId);
          if (!inProject) return { ok: false, reason: 'not-found', error: '该来源不在此项目中或不存在' };
          const src = message.sourceId === srcA.id ? srcA : srcShared;
          const chunks: ProjectKnowledgeItem[] = chunkAvailable
            ? [{
                chunkId: sharedChunkId,
                sourceId: src.id,
                chunkIndex: 0,
                content: 'shared knowledge',
                fromMs: 125_500,
                toMs: 130_500,
                reference: reference(src, sharedChunkId, 125_500),
              }]
            : [];
          return { ok: true, projectId: message.projectId, sourceId: src.id, chunks };
        }
        case 'SEARCH_WORKSPACE':
          return searchImpl(message);
        default:
          return null;
      }
    });
    tabsCreate = vi.fn();
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'uuid') });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
        openOptionsPage: vi.fn(),
        connect: vi.fn(() => ({
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
          onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
          postMessage: vi.fn(),
          disconnect: vi.fn(),
        })),
      },
      tabs: { create: tabsCreate },
      storage: { local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(): Promise<ReactTestRenderer> {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    return renderer;
  }

  async function searchFor(renderer: ReactTestRenderer, query: string, settle = true) {
    act(() => {
      byTestId(renderer.root, 'workspace-search-input').props.onChange({ target: { value: query } });
    });
    const submit = () => byTestId(renderer.root, 'workspace-search-form').props.onSubmit({ preventDefault: vi.fn() });
    if (settle) {
      await act(async () => {
        await submit();
      });
    } else {
      act(() => {
        void submit();
      });
    }
  }

  async function click(renderer: ReactTestRenderer, id: string) {
    await act(async () => {
      await byTestId(renderer.root, id).props.onClick();
    });
  }

  const calls = (type: string) => sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === type);

  it('shows all four sections from one SEARCH_WORKSPACE request; a shared Source is one row listing both Projects', async () => {
    const renderer = await mount();
    await searchFor(renderer, '  课程  ');
    expect(calls('SEARCH_WORKSPACE')).toEqual([{ type: 'SEARCH_WORKSPACE', query: '课程' }]);
    for (const section of ['projects', 'sources', 'conversations', 'knowledge']) {
      expect(byTestId(renderer.root, `workspace-search-${section}`)).toBeDefined();
    }
    expect(allByTestId(renderer.root, `ws-source-${srcShared.id}`)).toHaveLength(1);
    expect(text(byTestId(renderer.root, `ws-source-projects-${srcShared.id}`))).toBe('项目A项目B');
    const sourceRow = byTestId(renderer.root, `ws-source-${srcShared.id}`);
    const sourceTitle = sourceRow.findAll((n) => typeof n.props?.className === 'string' && n.props.className.includes('font-serif') && n.props.className.includes('tracking-[0.02em]'));
    expect(sourceTitle.length).toBeGreaterThan(0);
  });

  it('opens Project and Conversation results after re-reading them, and closes the search', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');
    await click(renderer, 'ws-project-p-b');
    expect(calls('GET_PROJECT')).toEqual([{ type: 'GET_PROJECT', projectId: 'p-b' }]);
    expect(allByTestId(renderer.root, 'workspace-search-panel')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail').findByType('h2').children).toContain('项目B');

    await searchFor(renderer, 'x');
    await click(renderer, 'ws-conversation-c-1');
    expect(byTestId(renderer.root, 'conversation-detail').findByType('h2').children).toContain('复习会话');
  });

  it('a single-Project Source opens in that Project with its Knowledge browsed through the same Project scope', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');
    await click(renderer, `ws-source-${srcA.id}`);
    expect(allByTestId(renderer.root, 'workspace-search-source-chooser')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail').findByType('h2').children).toContain('项目A');
    expect(byTestId(renderer.root, `source-item-${srcA.id}`)).toBeDefined();
  });

  it('a shared Source requires choosing a Project; nothing is opened until the user picks one', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');
    await click(renderer, `ws-source-${srcShared.id}`);
    const chooser = byTestId(renderer.root, 'workspace-search-source-chooser');
    expect(chooser).toBeDefined();
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);

    await click(renderer, 'workspace-search-choose-p-b');
    expect(byTestId(renderer.root, 'project-detail').findByType('h2').children).toContain('项目B');
    expect(byTestId(renderer.root, `source-item-${srcShared.id}`)).toBeDefined();
  });

  it('a Project chosen for a shared Source that lost that membership is refused and the search re-runs', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');
    await click(renderer, `ws-source-${srcShared.id}`);
    owners[srcShared.id] = [projectA];
    const before = calls('SEARCH_WORKSPACE').length;
    await click(renderer, 'workspace-search-choose-p-b');
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('已不在所选项目中');
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
    expect(calls('SEARCH_WORKSPACE').length).toBe(before + 1);
    expect(calls('GET_SOURCE_KNOWLEDGE_CHUNKS')).toHaveLength(0);
  });

  it('Knowledge opens the Bilibili part at its timestamp from a freshly re-read reference', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');
    await click(renderer, `ws-knowledge-open-${sharedChunkId}`);
    expect(calls('GET_SOURCE_KNOWLEDGE_CHUNKS')).toHaveLength(1);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.bilibili.com/video/BV1shared?p=2&t=125' });
  });

  it('stale results never navigate: deleted Project, deleted Conversation, orphaned Source, vanished Knowledge', async () => {
    const renderer = await mount();
    await searchFor(renderer, 'x');

    projects = [projectA];
    await click(renderer, 'ws-project-p-b');
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('项目已不存在');
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);

    conversations = [];
    await searchFor(renderer, 'x');
    const staleConversationResults = results('x');
    searchImpl = async () => ({ ...staleConversationResults, conversations: [{ id: 'c-1', title: '复习会话', updatedAt: 5, projects: [] }] });
    await searchFor(renderer, 'x');
    await click(renderer, 'ws-conversation-c-1');
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('会话已被删除');
    expect(allByTestId(renderer.root, 'conversation-detail')).toHaveLength(0);

    owners[srcA.id] = [];
    await searchFor(renderer, 'x');
    await click(renderer, `ws-source-${srcA.id}`);
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('不属于任何项目');
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);

    chunkAvailable = false;
    await searchFor(renderer, 'x');
    await click(renderer, `ws-knowledge-open-${sharedChunkId}`);
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('知识片段已不可用');
    owners[srcShared.id] = [];
    await searchFor(renderer, 'x');
    await click(renderer, `ws-knowledge-open-${sharedChunkId}`);
    expect(text(byTestId(renderer.root, 'workspace-search-notice'))).toContain('不在任何项目中');
    expect(tabsCreate).not.toHaveBeenCalled();
  });

  it('rapid query A then B: a late reply for A never replaces B', async () => {
    const slowA = deferred<void>();
    searchImpl = async (message) => {
      if (message.query === 'A') {
        await slowA.promise;
        return { ...results('A'), projects: [{ id: 'p-a', name: '只属于A的结果', updatedAt: 1 }] };
      }
      return { ...results('B'), projects: [{ id: 'p-b', name: '项目B', updatedAt: 1 }], sources: [], conversations: [], knowledge: [] };
    };
    const renderer = await mount();
    await searchFor(renderer, 'A', false);
    expect(byTestId(renderer.root, 'workspace-search-loading')).toBeDefined();
    await searchFor(renderer, 'B');
    await act(async () => {
      slowA.resolve();
    });
    expect(byTestId(renderer.root, 'workspace-search-panel').findByType('h2').children).toContain('搜索「B」');
    expect(allByTestId(renderer.root, 'ws-project-p-a')).toHaveLength(0);
    expect(byTestId(renderer.root, 'ws-project-p-b')).toBeDefined();
  });

  it('a navigation superseded by a new search or by closing the search does nothing when it resolves', async () => {
    const gate = deferred<void>();
    overrides.GET_PROJECT = async (message) => {
      await gate.promise;
      return projects.find((p) => p.id === message.projectId) ?? null;
    };
    const renderer = await mount();
    await searchFor(renderer, 'x');
    act(() => {
      void byTestId(renderer.root, 'ws-project-p-a').props.onClick();
    });
    await searchFor(renderer, 'y');
    await act(async () => {
      gate.resolve();
    });
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
    expect(byTestId(renderer.root, 'workspace-search-panel').findByType('h2').children).toContain('搜索「y」');

    const gate2 = deferred<void>();
    overrides.GET_PROJECT = async () => {
      await gate2.promise;
      return projectA;
    };
    act(() => {
      void byTestId(renderer.root, 'ws-project-p-a').props.onClick();
    });
    await click(renderer, 'workspace-search-close');
    await act(async () => {
      gate2.resolve();
    });
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
    expect(byTestId(renderer.root, 'workspace-home')).toBeDefined();
  });

  it('renders empty and error states, and sidebar navigation closes the search', async () => {
    const renderer = await mount();
    searchImpl = async (message) => ({ ok: true, query: String(message.query), projects: [], sources: [], conversations: [], knowledge: [] });
    await searchFor(renderer, 'nothing');
    expect(byTestId(renderer.root, 'workspace-search-empty')).toBeDefined();

    searchImpl = async () => ({ ok: false, reason: 'network-error', error: '索引读取失败' });
    await searchFor(renderer, 'boom');
    expect(text(byTestId(renderer.root, 'workspace-search-error'))).toContain('索引读取失败');

    await act(async () => {
      byTestId(renderer.root, 'project-nav-item-p-a').props.onClick();
    });
    expect(allByTestId(renderer.root, 'workspace-search-panel')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();
  });

  it('works after a Workspace reload', async () => {
    const first = await mount();
    await searchFor(first, 'x');
    act(() => first.unmount());
    const reloaded = await mount();
    expect(allByTestId(reloaded.root, 'workspace-search-panel')).toHaveLength(0);
    await searchFor(reloaded, 'x');
    expect(byTestId(reloaded.root, 'workspace-search-results')).toBeDefined();
    await click(reloaded, `ws-knowledge-open-${sharedChunkId}`);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.bilibili.com/video/BV1shared?p=2&t=125' });
  });

  it('highlights search query terms within knowledge snippets and safely handles regex special characters like a.b(', async () => {
    searchImpl = async (message) => ({
      ok: true,
      query: String(message.query),
      projects: [],
      sources: [],
      conversations: [],
      knowledge: [
        {
          chunkId: 'chunk-regex-1',
          content: 'This is a test snippet containing a.b( inside text.',
          fromMs: 1000,
          toMs: 5000,
          score: 0.9,
          similarity: 0.9,
          sourceId: 'src-1',
          sourceTitle: 'Regex Test Source',
          projects: [{ id: 'p-a', name: '项目A' }],
          reference: {
            id: 'ref-1',
            kind: 'video',
            sourceId: 'src-1',
            title: 'Regex Test Source',
            url: 'https://example.com',
            fromMs: 1000,
            toMs: 5000,
          },
        },
      ],
    });

    const renderer = await mount();
    // Search with regex special characters: 'a.b('
    await searchFor(renderer, 'a.b(');

    expect(byTestId(renderer.root, 'workspace-search-results')).toBeDefined();
    const knowledgeRow = byTestId(renderer.root, 'ws-knowledge-chunk-regex-1');
    expect(knowledgeRow).toBeDefined();

    // Check highlighted term
    const highlights = knowledgeRow.findAll((node) => node.props['data-testid'] === 'search-highlight');
    expect(highlights.length).toBeGreaterThan(0);
    expect(highlights[0]!.children).toContain('a.b(');
    expect(highlights[0]!.props.style?.color).toBe('var(--vsub-highlight)');

    // Check knowledge-hit source name button uses serif typography per §4
    const sourceNameBtn = knowledgeRow.findByProps({ 'data-testid': 'ws-knowledge-source-chunk-regex-1' });
    expect(sourceNameBtn.props.className).toContain('font-serif');
    expect(sourceNameBtn.props.className).toContain('tracking-[0.02em]');
  });

  it('renders explanatory text for empty sections per §3.9 without hiding the sections', async () => {
    searchImpl = async (message) => ({
      ok: true,
      query: String(message.query),
      projects: [{ id: 'p-a', name: '项目A', updatedAt: 1 }],
      sources: [],
      conversations: [],
      knowledge: [],
    });

    const renderer = await mount();
    await searchFor(renderer, '项目A');

    // All sections are present
    expect(byTestId(renderer.root, 'workspace-search-projects')).toBeDefined();
    expect(byTestId(renderer.root, 'workspace-search-sources')).toBeDefined();
    expect(byTestId(renderer.root, 'workspace-search-conversations')).toBeDefined();
    expect(byTestId(renderer.root, 'workspace-search-knowledge')).toBeDefined();

    // Empty sections render explanatory text
    expect(text(byTestId(renderer.root, 'workspace-search-sources'))).toContain('没有标题或网址匹配的来源');
    expect(text(byTestId(renderer.root, 'workspace-search-conversations'))).toContain('没有标题匹配的会话');
    expect(text(byTestId(renderer.root, 'workspace-search-knowledge'))).toContain('没有内容匹配的知识片段');
  });

  it('renders clear button in search input when draft is typed and clears search on click', async () => {
    const renderer = await mount();
    expect(allByTestId(renderer.root, 'workspace-search-clear-btn')).toHaveLength(0);

    // Typing search query shows clear button
    act(() => {
      byTestId(renderer.root, 'workspace-search-input').props.onChange({ target: { value: '测试查询' } });
    });
    expect(allByTestId(renderer.root, 'workspace-search-clear-btn')).toHaveLength(1);

    // Clicking clear resets input
    await click(renderer, 'workspace-search-clear-btn');
    expect(byTestId(renderer.root, 'workspace-search-input').props.value).toBe('');
    expect(allByTestId(renderer.root, 'workspace-search-clear-btn')).toHaveLength(0);
  });
});
