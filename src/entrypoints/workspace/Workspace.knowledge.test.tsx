import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type {
  ImportProjectSourceResult,
  Project,
  ProjectSourceKnowledgeStatusResult,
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

function source(id: string): Source {
  return {
    id,
    type: 'video',
    canonicalKey: `video:bilibili:${id}`,
    title: id,
    url: `https://www.bilibili.com/video/${id}`,
    video: { tid: 'bilibili', vid: id },
    createdAt: 1,
    updatedAt: 1,
  };
}

function row(sourceId: string, overrides: Partial<SourceKnowledgeStatus>): SourceKnowledgeStatus {
  return {
    sourceId,
    readiness: 'pending',
    chunksCount: 0,
    hasOriginalTranscript: false,
    canFetchTranscript: true,
    projectCount: 1,
    ...overrides,
  };
}

function reply(rows: SourceKnowledgeStatus[]): ProjectSourceKnowledgeStatusResult {
  return { ok: true, projectId: 'p-1', sources: rows, summary: summarizeKnowledgeReadiness(rows) };
}

describe('Workspace Knowledge readiness (Slice B)', () => {
  const projects: Project[] = [{ id: 'p-1', name: '课程', createdAt: 1, updatedAt: 1 }];
  let statusRows: SourceKnowledgeStatus[];
  let importGate: { resolve: (value: ImportProjectSourceResult) => void } | null;
  let sendMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    importGate = null;
    statusRows = [
      row('s-ready', { readiness: 'ready', chunksCount: 4, projectCount: 2 }),
      row('s-pending', { readiness: 'pending' }),
      row('s-failed', { readiness: 'failed', error: '索引写入失败', hasOriginalTranscript: true }),
      row('s-nocontent', { readiness: 'needs-source-content', canFetchTranscript: false }),
    ];
    sendMock = vi.fn(async (message: Message) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return projects;
        case 'GET_CONVERSATIONS':
          return [];
        case 'GET_PROJECT_SOURCES':
          return statusRows.map((r) => source(r.sourceId));
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          return reply(statusRows.map((r) => ({ ...r })));
        case 'IMPORT_PROJECT_SOURCE':
          return new Promise<ImportProjectSourceResult>((resolve) => {
            importGate = { resolve };
          });
        default:
          return null;
      }
    });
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
      runtime: { sendMessage: sendMock, openOptionsPage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
      storage: { local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openProject(): Promise<ReactTestRenderer> {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    await act(async () => {
      byTestId(renderer.root, 'project-nav-item-p-1').props.onClick();
    });
    return renderer;
  }

  // Readiness shows once per row, on the line under the title.
  function badge(renderer: ReactTestRenderer, id: string): string {
    return byTestId(renderer.root, `source-readiness-${id}`).props['data-readiness'];
  }

  it('renders the summary and one badge per Source from a single batched request', async () => {
    const renderer = await openProject();

    const statusCalls = sendMock.mock.calls.filter(([m]) => (m as Message).type === 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS');
    expect(statusCalls).toHaveLength(1);
    expect(sendMock.mock.calls.filter(([m]) => (m as Message).type === 'GET_AUTO_INDEX_STATUS')).toHaveLength(0);

    expect(text(byTestId(renderer.root, 'project-knowledge-summary'))).toBe(
      '4 个来源 · 1 个可检索 · 2 个待处理 · 1 个失败',
    );
    expect(badge(renderer, 's-ready')).toBe('ready');
    expect(text(byTestId(renderer.root, 'source-readiness-s-ready'))).toBe('可检索');
    expect(text(byTestId(renderer.root, 'knowledge-shared-s-ready'))).toContain('2 个项目');
    expect(badge(renderer, 's-pending')).toBe('pending');
    expect(text(byTestId(renderer.root, 'source-readiness-s-pending'))).toBe('待建立');
    expect(text(byTestId(renderer.root, 'knowledge-action-s-pending'))).toBe('获取字幕并建立知识');
    expect(text(byTestId(renderer.root, 'source-readiness-s-failed'))).toBe('建立失败');
    expect(text(byTestId(renderer.root, 'knowledge-error-s-failed'))).toContain('索引写入失败');
    expect(text(byTestId(renderer.root, 'knowledge-action-s-failed'))).toBe('重试建立知识');
    expect(text(byTestId(renderer.root, 'source-readiness-s-nocontent'))).toBe('缺少字幕');
    // No second badge repeating the same state inside the row.
    expect(allByTestId(renderer.root, 'knowledge-badge-s-ready')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'knowledge-action-s-nocontent')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'knowledge-action-s-ready')).toHaveLength(0);

    const summary = summarizeKnowledgeReadiness(statusRows);
    const rendered = ['ready', 'pending', 'failed', 'needs-source-content'].map(
      (r) => statusRows.filter((s) => s.readiness === r).length,
    );
    expect(rendered[0]).toBe(summary.ready);
    expect(rendered[1]! + rendered[3]!).toBe(summary.pending);
    expect(rendered[2]).toBe(summary.failed);
  });

  it('failed -> retry shows worker-reported indexing, then ready; never ready before the worker says so', async () => {
    const renderer = await openProject();

    statusRows = statusRows.map((r) => (r.sourceId === 's-failed' ? { ...r, readiness: 'indexing', error: undefined } : r));
    await act(async () => {
      byTestId(renderer.root, 'knowledge-action-s-failed').props.onClick();
    });

    const importCalls = sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(1);
    expect(importCalls[0]).toMatchObject({ projectId: 'p-1', sourceId: 's-failed' });
    expect(badge(renderer, 's-failed')).toBe('indexing');
    // No second trigger while the worker is indexing this Source.
    expect(allByTestId(renderer.root, 'knowledge-action-s-failed')).toHaveLength(0);

    statusRows = statusRows.map((r) => (r.sourceId === 's-failed' ? { ...r, readiness: 'ready', chunksCount: 2 } : r));
    await act(async () => {
      importGate!.resolve({ ok: true, status: 'indexed', operationId: 'x', projectId: 'p-1', sourceId: 's-failed' });
    });

    expect(badge(renderer, 's-failed')).toBe('ready');
    expect(text(byTestId(renderer.root, 'project-knowledge-summary'))).toBe(
      '4 个来源 · 2 个可检索 · 2 个待处理 · 0 个失败',
    );
  });

  it('rebuild on a ready Source with a failed refresh forces the reindex and shows the cleared state', async () => {
    statusRows = statusRows.map((r) =>
      r.sourceId === 's-ready' ? { ...r, error: '最近一次刷新失败', hasOriginalTranscript: true } : r,
    );
    const renderer = await openProject();
    expect(text(byTestId(renderer.root, 'knowledge-error-s-ready'))).toContain('最近一次刷新失败');
    const action = byTestId(renderer.root, 'knowledge-action-s-ready');
    expect(text(action)).toBe('重新建立');

    statusRows = statusRows.map((r) => (r.sourceId === 's-ready' ? { ...r, readiness: 'indexing', error: undefined } : r));
    await act(async () => {
      action.props.onClick();
    });
    const importCalls = sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(1);
    expect(importCalls[0]).toMatchObject({ projectId: 'p-1', sourceId: 's-ready', force: true });

    statusRows = statusRows.map((r) => (r.sourceId === 's-ready' ? { ...r, readiness: 'ready', error: undefined } : r));
    await act(async () => {
      importGate!.resolve({ ok: true, status: 'indexed', operationId: 'x', projectId: 'p-1', sourceId: 's-ready' });
    });
    expect(badge(renderer, 's-ready')).toBe('ready');
    expect(allByTestId(renderer.root, 'knowledge-error-s-ready')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'knowledge-action-s-ready')).toHaveLength(0);
  });

  it('every user retry path sends force: true', async () => {
    const renderer = await openProject();
    await act(async () => {
      byTestId(renderer.root, 'knowledge-action-s-pending').props.onClick();
    });
    const [call] = sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(call).toMatchObject({ sourceId: 's-pending', force: true });
  });

  it('a failed retry reports the failure and keeps the durable non-ready state', async () => {
    const renderer = await openProject();
    await act(async () => {
      byTestId(renderer.root, 'knowledge-action-s-pending').props.onClick();
    });
    await act(async () => {
      importGate!.resolve({
        ok: false,
        reason: 'no-subtitles',
        error: 'No subtitles available for this video',
        operationId: 'x',
        projectId: 'p-1',
        sourceId: 's-pending',
      });
    });
    expect(badge(renderer, 's-pending')).toBe('pending');
    expect(text(byTestId(renderer.root, 'knowledge-retry-error-s-pending'))).toContain('该视频没有可用字幕');
  });

  it('polls while the worker reports indexing and stops once work settles; remount reads the same durable state', async () => {
    vi.useFakeTimers();
    statusRows = statusRows.map((r) => (r.sourceId === 's-pending' ? { ...r, readiness: 'indexing' } : r));
    const renderer = await openProject();
    const countStatus = () =>
      sendMock.mock.calls.filter(([m]) => (m as Message).type === 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS').length;
    const initial = countStatus();

    statusRows = statusRows.map((r) => (r.sourceId === 's-pending' ? { ...r, readiness: 'ready', chunksCount: 1 } : r));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(countStatus()).toBe(initial + 1);
    expect(badge(renderer, 's-pending')).toBe('ready');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(countStatus()).toBe(initial + 1);

    act(() => renderer.unmount());
    vi.useRealTimers();
    const reopened = await openProject();
    expect(badge(reopened, 's-pending')).toBe('ready');
    expect(text(byTestId(reopened.root, 'project-knowledge-summary'))).toBe(
      '4 个来源 · 2 个可检索 · 1 个待处理 · 1 个失败',
    );
  });
});
