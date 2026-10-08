import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectSourceImportJob } from '@/core/messaging';
import { Workspace } from './Workspace';
import { WORKSPACE_IMPORT_JOB_POLL_MS } from './useProjectImportJob';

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

function job(
  statuses: ProjectSourceImportJob['items'][number]['status'][],
  status: ProjectSourceImportJob['status'],
  projectId = 'p-1',
): ProjectSourceImportJob {
  return {
    id: `job-${projectId}`,
    projectId,
    status,
    currentIndex: 0,
    items: statuses.map((itemStatus, i) => ({
      sourceId: `s-${i + 1}`,
      title: `P${i + 1}`,
      status: itemStatus,
      ...(itemStatus === 'failed' ? { reason: 'no-subtitles' as const, error: 'none' } : {}),
    })),
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('Workspace import job panel (Slice C)', () => {
  const projects: Project[] = [
    { id: 'p-1', name: '课程一', createdAt: 1, updatedAt: 2 },
    { id: 'p-2', name: '课程二', createdAt: 1, updatedAt: 1 },
  ];
  let jobs: ProjectSourceImportJob[];
  let sendMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    jobs = [];
    sendMock = vi.fn(async (message: Message) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return projects;
        case 'GET_CONVERSATIONS':
          return [];
        case 'GET_PROJECT_SOURCES':
          return [];
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          return {
            ok: true,
            projectId: message.projectId,
            sources: [],
            summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 },
          };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: jobs.filter((j) => j.projectId === message.projectId) };
        case 'CANCEL_PROJECT_SOURCE_IMPORT_JOB':
          jobs = jobs.map((j) => (j.id === message.jobId ? { ...j, cancelRequested: true } : j));
          return { ok: true, job: jobs.find((j) => j.id === message.jobId) };
        case 'RETRY_PROJECT_SOURCE_IMPORT_JOB':
          jobs = jobs.map((j) =>
            j.id === message.jobId
              ? {
                  ...j,
                  status: 'queued' as const,
                  items: j.items.map((item) => (item.status === 'indexed' ? item : { ...item, status: 'pending' as const })),
                }
              : j,
          );
          return { ok: true, job: jobs.find((j) => j.id === message.jobId) };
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
      visibilityState: 'visible',
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: sendMock, openOptionsPage: vi.fn() },
      storage: { local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openProject(id = 'p-1'): Promise<ReactTestRenderer> {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    await act(async () => {
      byTestId(renderer.root, `project-nav-item-${id}`).props.onClick();
    });
    return renderer;
  }

  const count = (type: string) => sendMock.mock.calls.filter(([m]) => (m as Message).type === type).length;

  it('shows the running job with total progress and per-item state, and cancels through the worker', async () => {
    jobs = [job(['indexed', 'running', 'pending'], 'running')];
    const renderer = await openProject();

    const panel = byTestId(renderer.root, 'project-import-job-panel');
    expect(panel.props['data-status']).toBe('running');
    expect(text(byTestId(renderer.root, 'project-import-job-progress'))).toBe('1 / 3');
    expect(byTestId(renderer.root, 'project-import-job-item-s-1').props['data-status']).toBe('indexed');
    expect(byTestId(renderer.root, 'project-import-job-item-s-2').props['data-status']).toBe('running');
    expect(allByTestId(renderer.root, 'project-import-job-retry')).toHaveLength(0);

    await act(async () => {
      await byTestId(renderer.root, 'project-import-job-cancel').props.onClick();
    });
    expect(sendMock).toHaveBeenCalledWith({ type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB', jobId: 'job-p-1' });
    expect(text(byTestId(renderer.root, 'project-import-job-status'))).toBe('正在取消');
  });

  it('follows the job until it settles, then re-reads sources and readiness; retry covers only unfinished items', async () => {
    vi.useFakeTimers();
    jobs = [job(['indexed', 'running', 'pending'], 'running')];
    const renderer = await openProject();
    const sourcesBefore = count('GET_PROJECT_SOURCES');
    const statusBefore = count('GET_PROJECT_SOURCE_KNOWLEDGE_STATUS');

    jobs = [job(['indexed', 'failed', 'indexed'], 'partial')];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WORKSPACE_IMPORT_JOB_POLL_MS);
    });
    expect(byTestId(renderer.root, 'project-import-job-panel').props['data-status']).toBe('partial');
    expect(count('GET_PROJECT_SOURCES')).toBeGreaterThan(sourcesBefore);
    expect(count('GET_PROJECT_SOURCE_KNOWLEDGE_STATUS')).toBeGreaterThan(statusBefore);
    expect(text(byTestId(renderer.root, 'project-import-job-item-s-2'))).toContain('该视频没有可用字幕');

    const retry = byTestId(renderer.root, 'project-import-job-retry');
    expect(text(retry)).toBe('重试失败和未完成的 1 个');
    await act(async () => {
      await retry.props.onClick();
    });
    expect(sendMock).toHaveBeenCalledWith({ type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId: 'job-p-1' });
    expect(byTestId(renderer.root, 'project-import-job-item-s-1').props['data-status']).toBe('indexed');
    expect(byTestId(renderer.root, 'project-import-job-item-s-2').props['data-status']).toBe('pending');
  });

  it('an interrupted job offers to continue the remaining items', async () => {
    jobs = [job(['indexed', 'pending', 'pending'], 'interrupted')];
    const renderer = await openProject();
    expect(text(byTestId(renderer.root, 'project-import-job-retry'))).toBe('继续导入剩余 2 个');
    expect(allByTestId(renderer.root, 'project-import-job-cancel')).toHaveLength(0);
  });

  it("another project's job never shows up in this project", async () => {
    jobs = [job(['running'], 'running', 'p-2')];
    const renderer = await openProject('p-1');
    expect(allByTestId(renderer.root, 'project-import-job-panel')).toHaveLength(0);
    await act(async () => {
      byTestId(renderer.root, 'project-nav-item-p-2').props.onClick();
    });
    expect(byTestId(renderer.root, 'project-import-job-panel').props['data-status']).toBe('running');
  });
});
