import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type {
  Project,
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

describe('Workspace Project Knowledge & Sources in ContextRail (Phase 2)', () => {
  const projects: Project[] = [
    { id: 'p-a', name: 'A', createdAt: 1, updatedAt: 2 },
    { id: 'p-b', name: 'B', createdAt: 1, updatedAt: 1 },
  ];
  const srcA = source('p-a', 'BV1alpha', 1);
  const srcShared = source('p-a', 'BV1shared_2', 2);
  const srcB = source('p-b', 'BV1bravo', 1);
  let sourcesByProject: Record<string, Source[]>;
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
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    return renderer;
  }

  async function selectProject(renderer: ReactTestRenderer, id: string) {
    await act(async () => {
      byTestId(renderer.root, `project-nav-item-${id}`).props.onClick();
    });
  }

  const calls = (type: string) => sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === type);

  it('renders sources and readiness in ContextRail when project is selected', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');

    expect(calls('GET_PROJECT_SOURCES')).toContainEqual({ type: 'GET_PROJECT_SOURCES', projectId: 'p-a' });
    const sourcesSection = byTestId(renderer.root, 'project-sources-section');
    expect(sourcesSection).toBeDefined();

    expect(byTestId(renderer.root, `source-item-${srcA.id}`)).toBeDefined();
    expect(byTestId(renderer.root, `source-item-${srcShared.id}`)).toBeDefined();

    const links = allByTestId(renderer.root, 'source-url-link');
    expect(links).toHaveLength(2);
    expect(links[0]!.props.href).toContain('BV1alpha');
  });

  it('renders empty and error states for project sources', async () => {
    sourcesByProject['p-a'] = [];
    const renderer = await mount();
    await selectProject(renderer, 'p-a');

    expect(text(byTestId(renderer.root, 'project-sources-section'))).toContain('还没有视频');

    // Test sources error state
    sendMock.mockImplementation(async (msg: Message) => {
      if (msg.type === 'GET_PROJECT_SOURCES') throw new Error('数据库读取失败');
      if (msg.type === 'GET_PROJECTS') return projects;
      if (msg.type === 'GET_SETTINGS') return { theme: 'light' };
      if (msg.type === 'GET_CONVERSATIONS') return [];
      return null;
    });

    await selectProject(renderer, 'p-b');
    const sourcesSection = byTestId(renderer.root, 'project-sources-section');
    const alert = sourcesSection.findByProps({ role: 'alert' });
    expect(alert).toBeDefined();
    expect(text(alert)).toContain('数据库读取失败');
  });

  it('rapid consecutive project selections update to the latest project sources cleanly', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    await selectProject(renderer, 'p-b');

    expect(byTestId(renderer.root, `source-item-${srcB.id}`)).toBeDefined();
    expect(byTestId(renderer.root, `source-item-${srcShared.id}`)).toBeDefined();
    expect(allByTestId(renderer.root, `source-item-${srcA.id}`)).toHaveLength(0);
  });

  it('source rows never contain checkbox controls', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');

    const sourcesSection = byTestId(renderer.root, 'project-sources-section');
    const checkboxes = sourcesSection.findAll((node) => node.props.type === 'checkbox');
    expect(checkboxes).toHaveLength(0);
  });

  it('clicking a source row enters source detail in ContextRail and preserves open-in-site links', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');

    const srcRow = byTestId(renderer.root, `source-item-${srcA.id}`);
    const contextRailLink = byTestId(renderer.root, `open-source-${srcA.id}`);
    expect(contextRailLink.props.href).toBe(srcA.url);

    await act(async () => {
      srcRow.props.onClick();
    });

    const openLink = byTestId(renderer.root, 'detail-open-in-site');
    expect(openLink.props.href).toBe(srcA.url);
  });

  it('removing a Source removes it from the project sources list in ContextRail', async () => {
    const renderer = await mount();
    await selectProject(renderer, 'p-a');
    expect(byTestId(renderer.root, `source-item-${srcShared.id}`)).toBeDefined();

    // Trigger remove confirmation, then confirm
    await act(async () => {
      byTestId(renderer.root, `remove-source-${srcShared.id}`).props.onClick();
    });
    await act(async () => {
      byTestId(renderer.root, `remove-source-${srcShared.id}-confirm-btn`).props.onClick();
    });

    expect(calls('REMOVE_SOURCE_FROM_PROJECT')).toContainEqual({
      type: 'REMOVE_SOURCE_FROM_PROJECT',
      projectId: 'p-a',
      sourceId: srcShared.id,
    });
    expect(allByTestId(renderer.root, `source-item-${srcShared.id}`)).toHaveLength(0);
  });

  it('works again after a Workspace reload (fresh mount)', async () => {
    const first = await mount();
    await selectProject(first, 'p-a');
    expect(byTestId(first.root, `source-item-${srcA.id}`)).toBeDefined();

    const second = await mount();
    await selectProject(second, 'p-b');
    expect(byTestId(second.root, `source-item-${srcB.id}`)).toBeDefined();
  });
});
