import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';

const downloadFileMock = vi.fn();
vi.mock('@/core/export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/export')>();
  return { ...actual, downloadFile: (...args: unknown[]) => downloadFileMock(...args) };
});

const { Workspace } = await import('./Workspace');

type Message = { type: string; [key: string]: unknown };

function byTestId(root: ReactTestInstance, id: string): ReactTestInstance {
  return root.findByProps({ 'data-testid': id });
}

function allByTestId(root: ReactTestInstance, id: string): ReactTestInstance[] {
  return root.findAll((node) => node.props['data-testid'] === id && typeof node.type === 'string');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function source(id: string, title: string): Source {
  return {
    id,
    type: 'video',
    canonicalKey: id.replace(/^source:/, ''),
    title,
    url: `https://www.bilibili.com/video/${id}`,
    video: { tid: 'bilibili', vid: id },
    createdAt: 1,
    updatedAt: 1,
  };
}


/** Simulates the reader coming back to the workspace tab (window focus). */
async function returnToTab() {
  const calls = (window.addEventListener as unknown as { mock: { calls: Array<[string, () => void]> } }).mock.calls;
  await act(async () => {
    for (const [type, listener] of calls) if (type === 'focus') listener();
  });
}

describe('Workspace lifecycle (Slice A)', () => {
  let projects: Project[];
  let conversations: Conversation[];
  let sourcesByProject: Record<string, Source[]>;
  let sendMock: ReturnType<typeof vi.fn>;
  let overrides: Record<string, (message: Message) => unknown>;

  beforeEach(() => {
    downloadFileMock.mockReset();
    overrides = {};
    projects = [
      { id: 'p-1', name: '项目一', description: '描述一', createdAt: 1, updatedAt: 3 },
      { id: 'p-2', name: '项目二', createdAt: 1, updatedAt: 2 },
    ];
    conversations = [
      {
        id: 'c-1',
        title: '会话一',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1'],
        status: 'active',
        createdAt: 1,
        updatedAt: 5,
      },
      {
        id: 'c-2',
        title: '会话二',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-2'],
        status: 'active',
        createdAt: 1,
        updatedAt: 4,
      },
    ];
    sourcesByProject = {
      'p-1': [source('source:a', '视频 A'), source('source:shared', '共享视频')],
      'p-2': [source('source:shared', '共享视频')],
    };

    sendMock = vi.fn(async (message: Message) => {
      const override = overrides[message.type];
      if (override) return override(message);
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return [...projects];
        case 'GET_CONVERSATIONS':
          return [...conversations];
        case 'GET_CONVERSATION_MESSAGES':
          return [
            { id: 'm1', conversationId: message.conversationId, turnId: 't', role: 'user', content: '问题', status: 'complete', createdAt: 1 },
            { id: 'm2', conversationId: message.conversationId, turnId: 't', role: 'assistant', content: '回答', status: 'complete', createdAt: 2 },
          ];
        case 'GET_PROJECT_SOURCES':
          return [...(sourcesByProject[String(message.projectId)] ?? [])];
        case 'CREATE_PROJECT': {
          const project: Project = {
            id: 'p-new',
            name: String(message.name),
            ...(message.description ? { description: String(message.description) } : {}),
            createdAt: 10,
            updatedAt: 10,
          };
          projects = [project, ...projects];
          return project;
        }
        case 'UPDATE_PROJECT': {
          const existing = projects.find((p) => p.id === message.projectId);
          if (!existing) return null;
          const updated: Project = { ...existing, name: String(message.name), updatedAt: 20 };
          if (message.description) updated.description = String(message.description);
          else delete updated.description;
          projects = projects.map((p) => (p.id === updated.id ? updated : p));
          return updated;
        }
        case 'DELETE_PROJECT':
          projects = projects.filter((p) => p.id !== message.projectId);
          conversations = conversations.map((c) => ({
            ...c,
            projectIds: c.projectIds.filter((id) => id !== message.projectId),
          }));
          return { ok: true };
        case 'REMOVE_SOURCE_FROM_PROJECT': {
          const pid = String(message.projectId);
          sourcesByProject[pid] = (sourcesByProject[pid] ?? []).filter((s) => s.id !== message.sourceId);
          return { ok: true };
        }
        case 'UPDATE_CONVERSATION': {
          const patch = message.patch as Partial<Conversation>;
          const existing = conversations.find((c) => c.id === message.conversationId);
          if (!existing) return null;
          const updated = { ...existing, ...patch };
          conversations = conversations.map((c) => (c.id === updated.id ? updated : c));
          return updated;
        }
        case 'DELETE_CONVERSATION':
          conversations = conversations.filter((c) => c.id !== message.conversationId);
          return { ok: true };
        default:
          return null;
      }
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'uuid') });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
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
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: { local: { get: vi.fn(async () => ({})), onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(): Promise<ReactTestRenderer> {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    return renderer;
  }

  async function click(node: ReactTestInstance) {
    await act(async () => {
      await node.props.onClick?.();
    });
  }

  async function type(node: ReactTestInstance, value: string) {
    await act(async () => {
      node.props.onChange({ target: { value } });
    });
  }

  async function submit(node: ReactTestInstance) {
    await act(async () => {
      await node.props.onSubmit({ preventDefault: vi.fn() });
    });
  }

  function callsOf(type: string) {
    return sendMock.mock.calls.map(([m]) => m as Message).filter((m) => m.type === type);
  }

  it('empty workspace offers a direct create-project entry that creates and selects the project', async () => {
    projects = [];
    conversations = [];
    const renderer = await render();

    expect(byTestId(renderer.root, 'projects-empty-state')).toBeDefined();
    await click(byTestId(renderer.root, 'placeholder-create-project-btn'));

    // Full-page create view, name only
    expect(byTestId(renderer.root, 'new-project-page')).toBeDefined();
    expect(allByTestId(renderer.root, 'create-project-form-description')).toHaveLength(0);
    const form = byTestId(renderer.root, 'create-project-form');
    await type(byTestId(renderer.root, 'create-project-form-name'), '  新课程  ');
    await submit(form);

    expect(callsOf('CREATE_PROJECT')).toEqual([{ type: 'CREATE_PROJECT', name: '新课程' }]);
    expect(allByTestId(renderer.root, 'new-project-page')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'create-project-form')).toHaveLength(0);
    const detail = byTestId(renderer.root, 'project-detail');
    expect(detail.findByType('h2').children).toContain('新课程');
    // The name rises into its new page rather than the page just swapping.
    expect(detail.findByType('h2').props.className).toContain('title-rise');
    expect(byTestId(renderer.root, 'project-nav-item-p-new')).toBeDefined();
  });

  it('clicking a project in the nav leaves the new-project page, even the project already open', async () => {
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();

    await click(byTestId(renderer.root, 'open-create-project-btn'));
    expect(byTestId(renderer.root, 'new-project-page')).toBeDefined();
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);

    // Same project as before: the hash does not change, but the page must.
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    expect(allByTestId(renderer.root, 'new-project-page')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();

    // And the 返回 link still closes it in place.
    await click(byTestId(renderer.root, 'open-create-project-btn'));
    await click(byTestId(renderer.root, 'create-project-form-cancel'));
    expect(allByTestId(renderer.root, 'new-project-page')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();
  });

  it('create failure keeps the form open with an error and selects nothing', async () => {
    overrides.CREATE_PROJECT = () => {
      throw new Error('写入失败');
    };
    const renderer = await render();
    await click(byTestId(renderer.root, 'open-create-project-btn'));
    await type(byTestId(renderer.root, 'create-project-form-name'), '失败项目');
    await submit(byTestId(renderer.root, 'create-project-form'));

    const form = byTestId(renderer.root, 'create-project-form');
    expect(form.findAll((n) => n.props.role === 'alert')[0]?.children.join('')).toContain('写入失败');
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
  });

  it('renames a project through UPDATE_PROJECT without touching its description', async () => {
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    await click(byTestId(renderer.root, 'project-settings-menu-btn'));
    await click(byTestId(renderer.root, 'edit-project-btn'));

    await type(byTestId(renderer.root, 'edit-project-form-name'), '项目一（改）');
    expect(allByTestId(renderer.root, 'edit-project-form-description')).toHaveLength(0);
    await submit(byTestId(renderer.root, 'edit-project-form'));

    expect(callsOf('UPDATE_PROJECT')).toEqual([
      { type: 'UPDATE_PROJECT', projectId: 'p-1', name: '项目一（改）' },
    ]);
    const detail = byTestId(renderer.root, 'project-detail');
    expect(detail.findByType('h2').children).toContain('项目一（改）');
    expect(detail.findAll((n) => n.children.includes('暂无项目描述'))).toHaveLength(0);
    expect(allByTestId(renderer.root, 'edit-project-form')).toHaveLength(0);
  });

  it('project delete requires confirmation, then clears selection and the stale scope in conversations', async () => {
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));

    await click(byTestId(renderer.root, 'project-settings-menu-btn'));
    await click(byTestId(renderer.root, 'delete-project-btn'));
    expect(callsOf('DELETE_PROJECT')).toHaveLength(0);
    await click(byTestId(renderer.root, 'delete-project-btn-cancel-btn'));
    expect(callsOf('DELETE_PROJECT')).toHaveLength(0);
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();

    await click(byTestId(renderer.root, 'delete-project-btn'));
    const convRefreshesBefore = callsOf('GET_CONVERSATIONS').length;
    await click(byTestId(renderer.root, 'delete-project-btn-confirm-btn'));

    expect(callsOf('DELETE_PROJECT')).toEqual([{ type: 'DELETE_PROJECT', projectId: 'p-1' }]);
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
    expect(byTestId(renderer.root, 'workspace-home')).toBeDefined();
    expect(allByTestId(renderer.root, 'project-nav-item-p-1')).toHaveLength(0);
    expect(callsOf('GET_CONVERSATIONS').length).toBeGreaterThan(convRefreshesBefore);

    await click(byTestId(renderer.root, 'conversation-nav-item-c-1'));
    const convDetail = byTestId(renderer.root, 'conversation-detail');
    expect(convDetail.findAll((n) => n.children.includes('项目一')).length).toBe(0);
    expect(convDetail.findAll((n) => n.children.includes('p-1')).length).toBe(0);
  });

  it('project delete failure keeps the project selected and shows the error', async () => {
    overrides.DELETE_PROJECT = () => ({ ok: false, reason: 'network-error', error: '数据库繁忙' });
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    await click(byTestId(renderer.root, 'project-settings-menu-btn'));
    await click(byTestId(renderer.root, 'delete-project-btn'));
    await click(byTestId(renderer.root, 'delete-project-btn-confirm-btn'));

    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();
    expect(byTestId(renderer.root, 'project-action-error').findByType('span').children).toContain('数据库繁忙');
    expect(byTestId(renderer.root, 'project-nav-item-p-1')).toBeDefined();
  });

  it('a delete that settles after the user selected another project does not clear the new selection', async () => {
    const gate = deferred<{ ok: true }>();
    overrides.DELETE_PROJECT = (message) =>
      gate.promise.then((reply) => {
        projects = projects.filter((p) => p.id !== message.projectId);
        return reply;
      });
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    await click(byTestId(renderer.root, 'project-settings-menu-btn'));
    await click(byTestId(renderer.root, 'delete-project-btn'));
    let pending!: Promise<void>;
    act(() => {
      pending = byTestId(renderer.root, 'delete-project-btn-confirm-btn').props.onClick();
    });

    await click(byTestId(renderer.root, 'project-nav-item-p-2'));
    await act(async () => {
      gate.resolve({ ok: true });
      await pending;
    });

    const detail = byTestId(renderer.root, 'project-detail');
    expect(detail.findByType('h2').children).toContain('项目二');
    expect(allByTestId(renderer.root, 'project-nav-item-p-1')).toHaveLength(0);
  });

  it('a project that disappears by the time the reader returns to the tab drops the selection', async () => {
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-2'));
    projects = projects.filter((p) => p.id !== 'p-2');
    await returnToTab();
    expect(allByTestId(renderer.root, 'project-detail')).toHaveLength(0);
    expect(byTestId(renderer.root, 'workspace-home')).toBeDefined();
  });

  it('removes a Source membership only from the current project after confirmation', async () => {
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    expect(byTestId(renderer.root, 'source-item-source:shared')).toBeDefined();
    expect(byTestId(renderer.root, 'open-source-source:shared').props.href).toContain('source:shared');

    await click(byTestId(renderer.root, 'remove-source-source:shared'));
    expect(callsOf('REMOVE_SOURCE_FROM_PROJECT')).toHaveLength(0);
    await click(byTestId(renderer.root, 'remove-source-source:shared-confirm-btn'));

    expect(callsOf('REMOVE_SOURCE_FROM_PROJECT')).toEqual([
      { type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: 'p-1', sourceId: 'source:shared' },
    ]);
    expect(allByTestId(renderer.root, 'source-item-source:shared')).toHaveLength(0);
    expect(byTestId(renderer.root, 'source-item-source:a')).toBeDefined();

    // The other project still lists the shared source.
    await click(byTestId(renderer.root, 'project-nav-item-p-2'));
    expect(byTestId(renderer.root, 'source-item-source:shared')).toBeDefined();
  });

  it('source removal failure keeps the row and reports the error', async () => {
    overrides.REMOVE_SOURCE_FROM_PROJECT = () => ({ ok: false, reason: 'network-error', error: '移除被拒绝' });
    const renderer = await render();
    await click(byTestId(renderer.root, 'project-nav-item-p-1'));
    await click(byTestId(renderer.root, 'remove-source-source:a'));
    await click(byTestId(renderer.root, 'remove-source-source:a-confirm-btn'));
    expect(byTestId(renderer.root, 'source-item-source:a')).toBeDefined();
    expect(byTestId(renderer.root, 'project-action-error').findByType('span').children).toContain('移除被拒绝');
  });

  it('renames a conversation through UPDATE_CONVERSATION', async () => {
    const renderer = await render();
    await click(allByTestId(renderer.root, 'conversation-nav-item-c-1')[0]!);
    // 重命名 lives in the row's ⋯ menu in the left nav, and renames in place.
    await click(allByTestId(renderer.root, 'conversation-menu-btn-c-1')[0]!);
    await click(byTestId(renderer.root, 'rename-conversation-btn'));
    await type(byTestId(renderer.root, 'rename-conversation-input'), '新的标题');
    await submit(byTestId(renderer.root, 'rename-conversation-form'));

    expect(callsOf('UPDATE_CONVERSATION')).toEqual([
      { type: 'UPDATE_CONVERSATION', conversationId: 'c-1', patch: { title: '新的标题' } },
    ]);
    expect(byTestId(renderer.root, 'conversation-detail').findByType('h2').children).toContain('新的标题');
  });

  it('keeps only 导出 in the conversation header; 重命名 / 删除 live on the nav row, and Escape cancels a rename', async () => {
    const renderer = await render();
    await click(allByTestId(renderer.root, 'conversation-nav-item-c-1')[0]!);
    const detail = byTestId(renderer.root, 'conversation-detail');
    expect(detail.findAllByProps({ 'data-testid': 'rename-conversation-btn' })).toHaveLength(0);
    expect(detail.findAllByProps({ 'data-testid': 'delete-conversation-btn' })).toHaveLength(0);
    expect(byTestId(detail, 'export-conversation-btn')).toBeDefined();

    await click(allByTestId(renderer.root, 'conversation-menu-btn-c-1')[0]!);
    await click(byTestId(renderer.root, 'rename-conversation-btn'));
    const input = byTestId(renderer.root, 'rename-conversation-input');
    await act(async () => {
      input.props.onKeyDown({ key: 'Escape', preventDefault: () => {} });
    });
    expect(allByTestId(renderer.root, 'rename-conversation-form')).toHaveLength(0);
    expect(callsOf('UPDATE_CONVERSATION')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'conversation-nav-item-c-1').length).toBeGreaterThan(0);
  });

  it('deleting the selected conversation requires confirmation and leaves no stale detail or chat', async () => {
    const renderer = await render();
    await click(allByTestId(renderer.root, 'conversation-nav-item-c-1')[0]!);
    await click(allByTestId(renderer.root, 'conversation-menu-btn-c-1')[0]!);
    await click(byTestId(renderer.root, 'delete-conversation-btn'));
    expect(callsOf('DELETE_CONVERSATION')).toHaveLength(0);
    await click(byTestId(renderer.root, 'delete-conversation-btn-confirm-btn'));

    expect(callsOf('DELETE_CONVERSATION')).toEqual([{ type: 'DELETE_CONVERSATION', conversationId: 'c-1' }]);
    expect(allByTestId(renderer.root, 'conversation-detail')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'workspace-chat-container')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'conversation-nav-item-c-1')).toHaveLength(0);
    expect(allByTestId(renderer.root, 'conversation-nav-item-c-2').length).toBeGreaterThanOrEqual(1);
  });

  it('conversation delete failure keeps it selected and shows the error', async () => {
    overrides.DELETE_CONVERSATION = () => {
      throw new Error('删除失败');
    };
    const renderer = await render();
    await click(allByTestId(renderer.root, 'conversation-nav-item-c-2')[0]!);
    await click(allByTestId(renderer.root, 'conversation-menu-btn-c-2')[0]!);
    await click(byTestId(renderer.root, 'delete-conversation-btn'));
    await click(byTestId(renderer.root, 'delete-conversation-btn-confirm-btn'));
    expect(byTestId(renderer.root, 'conversation-detail')).toBeDefined();
    expect(byTestId(renderer.root, 'conversation-action-error').findByType('span').children).toContain('删除失败');
  });

  it('exports the conversation as Markdown from durable messages', async () => {
    const renderer = await render();
    await click(allByTestId(renderer.root, 'conversation-nav-item-c-2')[0]!);
    await click(byTestId(renderer.root, 'export-conversation-btn'));

    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    const [content, filename] = downloadFileMock.mock.calls[0] as [string, string];
    expect(filename).toBe('会话二.md');
    expect(content).toContain('# 会话记录: 会话二');
    expect(content).toContain('回答');
  });
});
