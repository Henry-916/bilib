import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type {
  Project,
  ProjectKnowledgeItem,
  ProjectKnowledgeSearchResult,
  SourceKnowledgeChunksResult,
  SourceKnowledgeStatus,
} from '@/core/messaging';
import { summarizeKnowledgeReadiness } from '@/core/knowledge-readiness';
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

function source(projectId: string, vid: string, part: number): Source {
  return {
    id: `source:video:bilibili:${vid}`,
    type: 'video',
    canonicalKey: `video:bilibili:${vid}`,
    title: `${projectId} ${vid}`,
    url: `https://www.bilibili.com/video/${vid.split('_')[0]}?p=${part}`,
    video: { tid: 'bilibili', vid },
    createdAt: 1,
    updatedAt: 1,
  };
}

function item(src: Source, index: number, fromMs: number, content: string, projectId: string): ProjectKnowledgeItem {
  const chunkId = `doc_${src.canonicalKey.slice(6)}_chunk_${index}`;
  return {
    chunkId,
    sourceId: src.id,
    chunkIndex: index,
    content,
    fromMs,
    toMs: fromMs + 5000,
    reference: {
      id: `knowledge:${chunkId}`,
      kind: 'video',
      sourceId: src.id,
      video: src.video,
      chunkId,
      projectId,
      title: src.title,
      url: src.url,
      fromMs,
      toMs: fromMs + 5000,
    },
  };
}

describe('Workspace Project Knowledge Explorer (P9A)', () => {
  const projects: Project[] = [
    { id: 'p-a', name: 'A', createdAt: 1, updatedAt: 2 },
    { id: 'p-b', name: 'B', createdAt: 1, updatedAt: 1 },
  ];
  const srcA = source('p-a', 'BV1alpha', 1);
  const srcShared = source('p-a', 'BV1shared_2', 2);
  const srcB = source('p-b', 'BV1bravo', 1);
  let sourcesByProject: Record<string, Source[]>;
  let searchImpl: (message: Message) => Promise<ProjectKnowledgeSearchResult>;
  let chunksImpl: (message: Message) => Promise<SourceKnowledgeChunksResult>;
  let sendMock: ReturnType<typeof vi.fn>;
  let tabsCreate: ReturnType<typeof vi.fn>;

  function statusFor(projectId: string) {
    const rows: SourceKnowledgeStatus[] = (sourcesByProject[projectId] ?? []).map((s) => ({
      sourceId: s.id,
      readiness: 'ready',
      chunksCount: 2,
      hasOriginalTranscript: true,
      canFetchTranscript: true,
      projectCount: 1,
    }));
    return { ok: true, projectId, sources: rows, summary: summarizeKnowledgeReadiness(rows) };
  }

  beforeEach(() => {
    sourcesByProject = { 'p-a': [srcA, srcShared], 'p-b': [srcB, srcShared] };
    searchImpl = async (message) => ({
      ok: true,
      projectId: String(message.projectId),
      query: String(message.query),
      hits:
        message.projectId === 'p-a'
          ? [item(srcShared, 0, 125_500, 'shared hit', 'p-a'), item(srcA, 1, 65_000, 'alpha hit', 'p-a')]
          : [item(srcB, 0, 1_000, 'bravo hit', 'p-b')],
    });
    chunksImpl = async (message) => {
      const list = sourcesByProject[String(message.projectId)] ?? [];
      const src = list.find((s) => s.id === message.sourceId);
      if (!src) return { ok: false, reason: 'not-found', error: '该来源不在此项目中或不存在' };
      return {
        ok: true,
        projectId: String(message.projectId),
        sourceId: src.id,
        chunks: [item(src, 0, 0, `${src.id} first`, String(message.projectId)), item(src, 1, 65_000, `${src.id} second`, String(message.projectId))],
      };
    };
    sendMock = vi.fn(async (message: Message) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return projects;
        case 'GET_CONVERSATIONS':
          return [];
        case 'GET_PROJECT_SOURCES':
          return sourcesByProject[String(message.projectId)] ?? [];
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          return statusFor(String(message.projectId));
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: [] };
        case 'SEARCH_PROJECT_KNOWLEDGE':
          return searchImpl(message);
        case 'GET_SOURCE_KNOWLEDGE_CHUNKS':
          return chunksImpl(message);
        case 'REMOVE_SOURCE_FROM_PROJECT': {
          const pid = String(message.projectId);
          sourcesByProject[pid] = (sourcesByProject[pid] ?? []).filter((s) => s.id !== message.sourceId);
          return { ok: true };
        }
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
      runtime: { sendMessage: sendMock, openOptionsPage: vi.fn() },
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
      renderer = create(<Workspace />);
    });
    return renderer;
  }

  async function selectProject(renderer: ReactTestRenderer, id: string) {
    await act(async () => {
      byTestId(renderer.root, `project-nav-item-${id}`).props.onClick();
    });
  }

  async function submitSearch(renderer: ReactTestRenderer, query: string, settle = true) {
    act(() => {
      byTestId(renderer.root, 'knowledge-search-input').props.onChange({ target: { value: query } });
    });
    const run = async () => {
      await byTestId(renderer.root, 'knowledge-search-form').props.onSubmit({ preventDefault: vi.fn() });
    };
    if (settle) {
      await act(run);
    } else {
      act(() => {
        void run();
      });
    }
  }

  const calls = (type: string) => sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === type);

  it('searches within the selected project and shows loading, then results that open the Bilibili part at its timestamp', async () => {
    const gate = deferred<void>();
    const base = searchImpl;
    searchImpl = async (message) => {
      await gate.promise;
      return base(message);
    };
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await submitSearch(renderer, '  shared  ', false);

    expect(calls('SEARCH_PROJECT_KNOWLEDGE')).toEqual([{ type: 'SEARCH_PROJECT_KNOWLEDGE', projectId: 'p-a', query: 'shared' }]);
    expect(text(byTestId(renderer.root, 'knowledge-search-loading'))).toContain('shared');

    await act(async () => {
      gate.resolve();
    });
    expect(text(byTestId(renderer.root, 'knowledge-search-count'))).toBe('「shared」共 2 条结果');
    const hitId = 'doc_bilibili:BV1shared_2_chunk_0';
    expect(byTestId(renderer.root, `knowledge-hit-${hitId}`)).toBeDefined();

    act(() => {
      byTestId(renderer.root, `knowledge-hit-open-${hitId}`).props.onClick();
    });
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.bilibili.com/video/BV1shared?p=2&t=125' });
  });

  it('renders empty and error states', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');

    searchImpl = async (message) => ({ ok: true, projectId: String(message.projectId), query: String(message.query), hits: [] });
    await submitSearch(renderer, 'nothing');
    expect(text(byTestId(renderer.root, 'knowledge-search-empty'))).toContain('nothing');

    searchImpl = async () => ({ ok: false, reason: 'network-error', error: '数据库繁忙' });
    await submitSearch(renderer, 'boom');
    expect(text(byTestId(renderer.root, 'knowledge-search-error'))).toContain('数据库繁忙');

    searchImpl = async () => {
      throw new Error('worker gone');
    };
    await submitSearch(renderer, 'throws');
    expect(text(byTestId(renderer.root, 'knowledge-search-error'))).toContain('worker gone');
  });

  it('rapid consecutive searches: a slow earlier response never replaces the newer one', async () => {
    const slow = deferred<void>();
    const base = searchImpl;
    searchImpl = async (message) => {
      if (message.query === 'first') {
        await slow.promise;
        return { ok: true, projectId: 'p-a', query: 'first', hits: [item(srcA, 5, 0, 'stale first hit', 'p-a')] };
      }
      return base(message);
    };
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await submitSearch(renderer, 'first', false);
    await submitSearch(renderer, 'second');
    expect(text(byTestId(renderer.root, 'knowledge-search-count'))).toBe('「second」共 2 条结果');

    await act(async () => {
      slow.resolve();
    });
    expect(text(byTestId(renderer.root, 'knowledge-search-count'))).toBe('「second」共 2 条结果');
    expect(allByTestId(renderer.root, 'knowledge-hit-doc_bilibili:BV1alpha_chunk_5')).toHaveLength(0);
  });

  it('switching project while a search or browse is pending never shows the old project data', async () => {
    const searchGate = deferred<void>();
    const chunkGate = deferred<void>();
    const baseSearch = searchImpl;
    const baseChunks = chunksImpl;
    searchImpl = async (message) => {
      if (message.projectId === 'p-a') await searchGate.promise;
      return baseSearch(message);
    };
    chunksImpl = async (message) => {
      if (message.projectId === 'p-a') await chunkGate.promise;
      return baseChunks(message);
    };
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await submitSearch(renderer, 'common', false);
    act(() => {
      void byTestId(renderer.root, `browse-source-knowledge-${srcA.id}`).props.onClick();
    });
    expect(byTestId(renderer.root, 'source-knowledge-loading')).toBeDefined();

    await selectProject(renderer, 'p-b');
    await act(async () => {
      searchGate.resolve();
      chunkGate.resolve();
    });

    expect(allByTestId(renderer.root, 'knowledge-search-results')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'knowledge-search-loading')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'source-knowledge-panel')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('alpha hit');

    await submitSearch(renderer, 'common');
    expect(text(byTestId(renderer.root, 'knowledge-search-count'))).toBe('「common」共 1 条结果');
    expect(byTestId(renderer.root, 'knowledge-hit-doc_bilibili:BV1bravo_chunk_0')).toBeDefined();
  });

  it('browses a Source in chunk order and opens each chunk at its timestamp; a not-found reply shows an error', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await act(async () => {
      await byTestId(renderer.root, `browse-source-knowledge-${srcA.id}`).props.onClick();
    });
    expect(calls('GET_SOURCE_KNOWLEDGE_CHUNKS')).toEqual([
      { type: 'GET_SOURCE_KNOWLEDGE_CHUNKS', projectId: 'p-a', sourceId: srcA.id },
    ]);
    const list = byTestId(renderer.root, 'source-knowledge-chunks');
    expect(list.findAll((n) => typeof n.type === 'string' && n.type === 'li')).toHaveLength(2);
    act(() => {
      byTestId(renderer.root, 'source-chunk-open-doc_bilibili:BV1alpha_chunk_1').props.onClick();
    });
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.bilibili.com/video/BV1alpha?p=1&t=65' });

    chunksImpl = async () => ({ ok: false, reason: 'not-found', error: '该来源不在此项目中或不存在' });
    await act(async () => {
      await byTestId(renderer.root, `browse-source-knowledge-${srcShared.id}`).props.onClick();
    });
    expect(text(byTestId(renderer.root, 'source-knowledge-error'))).toContain('不在此项目中');

    chunksImpl = async (message) => ({ ok: true, projectId: String(message.projectId), sourceId: String(message.sourceId), chunks: [] });
    await act(async () => {
      await byTestId(renderer.root, `browse-source-knowledge-${srcA.id}`).props.onClick();
    });
    expect(byTestId(renderer.root, 'source-knowledge-empty')).toBeDefined();
  });

  it('removing a Source closes its browse panel and re-runs the search against the new membership', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await submitSearch(renderer, 'common');
    await act(async () => {
      await byTestId(renderer.root, `browse-source-knowledge-${srcShared.id}`).props.onClick();
    });
    expect(byTestId(renderer.root, 'source-knowledge-panel')).toBeDefined();

    searchImpl = async (message) => ({
      ok: true,
      projectId: String(message.projectId),
      query: String(message.query),
      hits: [item(srcA, 1, 65_000, 'alpha hit', 'p-a')],
    });
    const before = calls('SEARCH_PROJECT_KNOWLEDGE').length;
    await act(async () => {
      byTestId(renderer.root, `remove-source-${srcShared.id}`).props.onClick();
    });
    await act(async () => {
      await byTestId(renderer.root, `remove-source-${srcShared.id}-confirm-btn`).props.onClick();
    });

    expect(allByTestId(renderer.root, 'source-knowledge-panel')).toHaveLength(0);
    expect(calls('SEARCH_PROJECT_KNOWLEDGE').length).toBe(before + 1);
    expect(text(byTestId(renderer.root, 'knowledge-search-count'))).toBe('「common」共 1 条结果');
    expect(allByTestId(renderer.root, 'knowledge-hit-doc_bilibili:BV1shared_2_chunk_0')).toHaveLength(0);
  });

  it('works again after a Workspace reload (fresh mount)', async () => {
    const first = await mount();
    await selectProject(first, 'p-a');
    await submitSearch(first, 'common');
    act(() => first.unmount());

    const reloaded = await mount();
    expect(allByTestId(reloaded.root, 'project-knowledge-explorer')).toHaveLength(0);
    await selectProject(reloaded, 'p-a');
    expect(allByTestId(reloaded.root, 'knowledge-search-results')).toHaveLength(0);
    await submitSearch(reloaded, 'common');
    expect(text(byTestId(reloaded.root, 'knowledge-search-count'))).toBe('「common」共 2 条结果');
  });
});
