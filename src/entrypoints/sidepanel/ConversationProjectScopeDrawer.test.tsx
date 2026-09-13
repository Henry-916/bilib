import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Project } from '@/core/messaging';
import {
  ConversationProjectScopeDrawer,
  type ConversationProjectScopeDrawerProps,
} from './ConversationProjectScopeDrawer';

const mockProjects: Project[] = [
  { id: 'p-a', name: '全栈架构设计', description: '系统架构', createdAt: 10, updatedAt: 10 },
  { id: 'p-b', name: '机器学习实战', description: '大模型与微调', createdAt: 20, updatedAt: 20 },
  { id: 'p-c', name: '算法高频精讲', description: 'LeetCode', createdAt: 30, updatedAt: 30 },
];

function makeConversation(
  id: string,
  projectIds: string[] = [],
  title = '测试会话',
): Conversation {
  return {
    id,
    title,
    scope: 'video',
    video: { tid: 'youtube', vid: 'v-1' },
    videoKey: 'youtube\u0000v-1',
    createdAt: 100,
    updatedAt: 100,
    status: 'active',
    projectIds,
  };
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ConversationProjectScopeDrawer component', () => {
  let sendMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_PROJECTS') {
        return mockProjects;
      }
      return null;
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders nothing when isOpen is false', () => {
    const conv = makeConversation('c-1', ['p-a']);
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={false}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={true}
        />,
      );
    });

    expect(renderer.toJSON()).toBeNull();
  });

  it('effective intersection with [A, missing, B] shows A/B and excludes missing', async () => {
    const conv = makeConversation('c-1', ['p-a', 'missing-project-id', 'p-b']);
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={true}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    const root = renderer.root;

    // Header counter should show 2 / 3 effective projects
    expect(root.findAllByProps({ children: '2 / 3' }).length).toBeGreaterThan(0);

    // Effective strip shows "已关联 2 个项目"
    expect(root.findAllByProps({ children: '已关联 2 个项目' }).length).toBeGreaterThan(0);

    // Selected chips/buttons for p-a and p-b
    const selectedBadges = root.findAllByProps({ children: '已选' });
    expect(selectedBadges.length).toBe(2);

    // p-c is not selected, shows "加入范围"
    const joinButtons = root.findAllByProps({ children: '加入范围' });
    expect(joinButtons.length).toBe(1);

    // 'missing-project-id' should never appear anywhere in the UI
    const allTextNodes = root.findAll((node) => typeof node.props.children === 'string');
    const hasMissing = allTextNodes.some((n) =>
      String(n.props.children).includes('missing-project-id'),
    );
    expect(hasMissing).toBe(false);
  });

  it('adding C calls setProjectIds with [A, B, C] (legacy missing ID stripped)', async () => {
    const conv = makeConversation('c-1', ['p-a', 'missing-project-id', 'p-b']);
    const setProjectIds = vi.fn(async (id: string, projectIds: string[]) => {
      return makeConversation(id, projectIds);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Find the "加入范围" button for p-c
    const joinBtn = renderer.root.findByProps({ 'aria-label': '加入 算法高频精讲' });
    expect(joinBtn).toBeDefined();

    await act(async () => {
      joinBtn.props.onClick();
    });

    expect(setProjectIds).toHaveBeenCalledTimes(1);
    expect(setProjectIds).toHaveBeenCalledWith('c-1', ['p-a', 'p-b', 'p-c']);
    // Crucial check: missing-project-id must NOT be included!
    expect(setProjectIds.mock.calls[0]![1]).not.toContain('missing-project-id');
  });

  it('add/remove sequence and returned-state update behavior through parent contract', async () => {
    let currentConv = makeConversation('c-1', ['p-a']);
    const setProjectIds = vi.fn(async (_id: string, projectIds: string[]) => {
      currentConv = makeConversation('c-1', projectIds);
      return currentConv;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Step 1: Initially p-a is selected, p-b is not selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);

    // Step 2: Add p-b
    const addB = renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' });
    await act(async () => {
      addB.props.onClick();
    });
    expect(setProjectIds).toHaveBeenLastCalledWith('c-1', ['p-a', 'p-b']);

    // Simulate parent state update via props
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });
    // Now both p-a and p-b are selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);

    // Step 3: Remove p-a via project list remove button
    const removeA = renderer.root.findByProps({ 'aria-label': '移除 全栈架构设计' });
    await act(async () => {
      removeA.props.onClick();
    });
    expect(setProjectIds).toHaveBeenLastCalledWith('c-1', ['p-b']);

    // Simulate parent state update
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);

    // Step 4: Remove p-b -> 0 selected is valid
    const removeB = renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' });
    await act(async () => {
      removeB.props.onClick();
    });
    expect(setProjectIds).toHaveBeenLastCalledWith('c-1', []);

    // Simulate parent state update to empty
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ children: '未关联项目' }).length).toBeGreaterThan(0);
  });

  it('switch C1=[A] to C2=[B,C] immediately renders C2 selection without preserving old selection', async () => {
    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-b', 'p-c'], '会话 2');

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // C1: p-a selected (1 selected)
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ children: '已关联 1 个项目' }).length).toBeGreaterThan(0);

    // Switch to C2 while drawer is open
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // C2: immediately reflects p-b and p-c (2 selected), p-a is NOT selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);
    expect(renderer.root.findAllByProps({ children: '已关联 2 个项目' }).length).toBeGreaterThan(0);

    const btnA = renderer.root.findByProps({ 'aria-label': '加入 全栈架构设计' });
    expect(btnA).toBeDefined(); // p-a is now available to join
  });

  it('delayed project fetch cannot show stale selection after switch', async () => {
    let resolveDelayedFetch!: (projs: Project[]) => void;
    const delayedPromise = new Promise<Project[]>((resolve) => {
      resolveDelayedFetch = resolve;
    });

    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-b'], '会话 2');

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          fetchProjectsOverride={() => delayedPromise}
        />,
      );
    });

    // While fetch is pending, switch to C2
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Now resolve the delayed fetch from C1
    await act(async () => {
      resolveDelayedFetch(mockProjects);
    });

    // Stale fetch must NOT set C1's selection! C2's scope ('p-b') must be shown!
    expect(renderer.root.findAllByProps({ children: '已关联 1 个项目' }).length).toBeGreaterThan(0);
    // 'p-b' is selected
    expect(renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' })).toBeDefined();
    // 'p-a' is NOT selected
    expect(renderer.root.findByProps({ 'aria-label': '加入 全栈架构设计' })).toBeDefined();
  });

  it('blocks parallel clicks while an update is in-flight and displays temporary busy state', async () => {
    let resolveUpdate!: (conv: Conversation | null) => void;
    const inFlightUpdate = new Promise<Conversation | null>((resolve) => {
      resolveUpdate = resolve;
    });

    const conv = makeConversation('c-1', ['p-a']);
    const setProjectIds = vi.fn(() => inFlightUpdate);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    const addB = renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' });

    // Click to add p-b
    await act(async () => {
      addB.props.onClick();
    });

    expect(setProjectIds).toHaveBeenCalledTimes(1);

    // Try clicking again while update is in-flight
    await act(async () => {
      addB.props.onClick();
    });
    // Should still be 1 call! Parallel click is blocked
    expect(setProjectIds).toHaveBeenCalledTimes(1);

    // Check temporary busy state
    expect(renderer.root.findAllByProps({ children: '处理中…' }).length).toBeGreaterThan(0);

    // Resolve update
    await act(async () => {
      resolveUpdate(makeConversation('c-1', ['p-a', 'p-b']));
    });

    // Busy state clears
    expect(renderer.root.findAllByProps({ children: '处理中…' }).length).toBe(0);
  });

  it('temporary UI (saveHistory=false) cannot mutate and displays warning banner', async () => {
    const conv = makeConversation('c-temp', ['p-a']);
    const setProjectIds = vi.fn();

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={false}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Warning banner is displayed
    expect(
      renderer.root.findAllByProps({
        children: '临时会话不保存知识范围（仅在开启保存历史记录时生效）',
      }).length,
    ).toBeGreaterThan(0);

    // Action buttons are disabled
    const addB = renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' });
    expect(addB.props.disabled).toBe(true);

    // Attempting to invoke handler directly does nothing
    await act(async () => {
      addB.props.onClick();
    });
    expect(setProjectIds).not.toHaveBeenCalled();
  });

  it('copes gracefully with no active conversation (activeConversation=null)', async () => {
    const setProjectIds = vi.fn();

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={null}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Informational alert displayed
    expect(
      renderer.root.findAllByProps({
        children: '当前无活跃会话，无法配置知识范围',
      }).length,
    ).toBeGreaterThan(0);

    // All buttons disabled and cannot mutate
    const addA = renderer.root.findByProps({ 'aria-label': '加入 全栈架构设计' });
    expect(addA.props.disabled).toBe(true);

    await act(async () => {
      addA.props.onClick();
    });
    expect(setProjectIds).not.toHaveBeenCalled();
  });

  it('update failure shows error and does not produce a lasting optimistic update', async () => {
    const conv = makeConversation('c-1', ['p-a']);
    const setProjectIds = vi.fn(async () => {
      throw new Error('Network error on update');
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={conv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    const addB = renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' });
    await act(async () => {
      addB.props.onClick();
    });

    // Error banner shown
    expect(renderer.root.findAllByProps({ children: 'Network error on update' }).length).toBeGreaterThan(0);

    // p-b is NOT selected (no lasting optimistic update)
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);
    expect(renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' })).toBeDefined();
  });

  it('calls onClose when close button is clicked', async () => {
    const onClose = vi.fn();
    const conv = makeConversation('c-1', ['p-a']);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={onClose}
          activeConversation={conv}
          saveHistory={true}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('regression: stale mutation completion from C1 cannot publish success/error into C2 or clear C2 busy lock', async () => {
    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-b'], '会话 2');

    const deferredC1 = deferred<Conversation | null>();
    const deferredC2 = deferred<Conversation | null>();

    const setProjectIds = vi.fn(async (id: string, _projectIds: string[]) => {
      if (id === 'c-1') return deferredC1.promise;
      if (id === 'c-2') return deferredC2.promise;
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Step 1: Trigger update on C1 (add p-b to C1)
    const addBToC1 = renderer.root.findByProps({ 'aria-label': '加入 机器学习实战' });
    await act(async () => {
      addBToC1.props.onClick();
    });
    expect(setProjectIds).toHaveBeenCalledWith('c-1', ['p-a', 'p-b']);

    // Step 2: Switch to C2 while C1 update is in-flight
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });

    // Step 3: Trigger update on C2 (add p-c to C2)
    const addCToC2 = renderer.root.findByProps({ 'aria-label': '加入 算法高频精讲' });
    await act(async () => {
      addCToC2.props.onClick();
    });
    expect(setProjectIds).toHaveBeenCalledWith('c-2', ['p-b', 'p-c']);

    // C2 is now busy
    expect(renderer.root.findAllByProps({ children: '处理中…' }).length).toBeGreaterThan(0);

    // Step 4: Late C1 completion occurs (success)
    await act(async () => {
      deferredC1.resolve(makeConversation('c-1', ['p-a', 'p-b']));
    });

    // Stale C1 success must NOT be published into C2!
    expect(
      renderer.root.findAllByProps({ children: '已更新知识范围（添加「机器学习实战」）' }).length,
    ).toBe(0);

    // Stale C1 completion must NOT clear C2's busy lock!
    expect(renderer.root.findAllByProps({ children: '处理中…' }).length).toBeGreaterThan(0);

    // Step 5: Resolve C2 update
    await act(async () => {
      deferredC2.resolve(makeConversation('c-2', ['p-b', 'p-c']));
    });

    // Now C2's success banner is displayed and busy lock is cleared
    expect(
      renderer.root.findAllByProps({ children: '已更新知识范围（添加「算法高频精讲」）' }).length,
    ).toBe(1);
    expect(renderer.root.findAllByProps({ children: '处理中…' }).length).toBe(0);
  });

  it('regression: pending or failed project fetch cannot drop valid B from C2=[A,B] based on stale projects', async () => {
    // C1 only had p-a in project list initially
    const initialProjects: Project[] = [mockProjects[0]!]; // only [p-a]
    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-a', 'p-b'], '会话 2');

    const deferredFetchC2 = deferred<Project[]>();
    const setProjectIds = vi.fn();

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => initialProjects}
        />,
      );
    });

    // C1 shows p-a selected from initialProjects
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);

    // Switch to C2, whose fetch is pending (deferred)
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={() => deferredFetchC2.promise}
        />,
      );
    });

    // Crucial check: While fetch is pending, old list [p-a] was cleared and unreadied.
    // Mutations are disabled, and it CANNOT drop valid 'p-b' based on stale [p-a]!
    const buttons = renderer.root.findAllByType('button');
    const actionButtons = buttons.filter(
      (b) => b.props['aria-label']?.startsWith('加入') || b.props['aria-label']?.startsWith('移除'),
    );
    // All add/remove buttons must be disabled while fetch is pending
    for (const btn of actionButtons) {
      expect(btn.props.disabled).toBe(true);
    }

    // setProjectIds was not called to drop p-b
    expect(setProjectIds).not.toHaveBeenCalled();

    // Now test failure: reject C2's pending fetch
    await act(async () => {
      deferredFetchC2.reject(new Error('Network failure'));
    });

    // Failure alert is displayed, projects remain unready, mutations remain disabled
    expect(renderer.root.findAllByProps({ children: 'Network failure' }).length).toBeGreaterThan(0);
    for (const btn of actionButtons) {
      expect(btn.props.disabled).toBe(true);
    }
    expect(setProjectIds).not.toHaveBeenCalled();

    // Finally, refetch succeeds with full projects [p-a, p-b, p-c]
    const refreshBtn = renderer.root.findByProps({ 'aria-label': '刷新项目列表' });
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => mockProjects}
        />,
      );
    });
    await act(async () => {
      refreshBtn.props.onClick();
    });

    // Now C2 shows both p-a and p-b as selected! Valid 'p-b' was never dropped!
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);
    expect(renderer.root.findByProps({ 'aria-label': '移除 全栈架构设计' })).toBeDefined();
    expect(renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' })).toBeDefined();
  });

  it('regression: synchronous C1 to C2 prop switch with deferred fetch leaves no active selection, actions, or callbacks on stale buttons', async () => {
    // Render C1 with only [A] ready
    const initialProjects: Project[] = [mockProjects[0]!]; // only [p-a]
    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-a', 'p-b'], '会话 2');

    const deferredFetchC2 = deferred<Project[]>();
    const setProjectIds = vi.fn();

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => initialProjects}
        />,
      );
    });

    // C1 is ready with only [A]
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);
    const staleRemoveA = renderer.root.findByProps({ 'aria-label': '移除 全栈架构设计' });
    expect(staleRemoveA).toBeDefined();
    const staleOnClick = staleRemoveA.props.onClick;

    // Synchronously update prop to C2=[A, B] with a deferred fetch
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={() => deferredFetchC2.promise}
        />,
      );
    });

    // 1. Verify no active selection based on old list
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ children: '已关联 1 个项目' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ children: '已关联 2 个项目' }).length).toBe(0);

    // 2. Verify no actions based on old list in the rendered view
    expect(renderer.root.findAllByProps({ 'aria-label': '移除 全栈架构设计' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'aria-label': '移除 机器学习实战' }).length).toBe(0);

    // 3. Verify no callback on directly-invoked stale button from C1
    await act(async () => {
      staleOnClick();
    });
    expect(setProjectIds).not.toHaveBeenCalled();

    // 4. Resolve deferred fetch for C2 with full projects [p-a, p-b, p-c]
    await act(async () => {
      deferredFetchC2.resolve(mockProjects);
    });

    // Now C2 has actionable projects and reflects both p-a and p-b as selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);
    expect(renderer.root.findAllByProps({ children: '已关联 2 个项目' }).length).toBe(1);
    expect(renderer.root.findByProps({ 'aria-label': '移除 全栈架构设计' })).toBeDefined();
    expect(renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' })).toBeDefined();
  });

  it('regression: stale project-fetch rejection from C1 cannot publish error or clear loading into C2', async () => {
    const c1 = makeConversation('c-1', ['p-a'], '会话 1');
    const c2 = makeConversation('c-2', ['p-b'], '会话 2');

    const deferredFetchC1 = deferred<Project[]>();
    const deferredFetchC2 = deferred<Project[]>();

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c1}
          saveHistory={true}
          fetchProjectsOverride={() => deferredFetchC1.promise}
        />,
      );
    });

    // C1 fetch is pending, loading indicator is visible
    expect(renderer.root.findAllByProps({ children: '加载项目列表中…' }).length).toBeGreaterThan(0);

    // Switch to C2
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={c2}
          saveHistory={true}
          fetchProjectsOverride={() => deferredFetchC2.promise}
        />,
      );
    });

    // While C2 fetch is pending, C1 fetch rejects with an error
    await act(async () => {
      deferredFetchC1.reject(new Error('Stale C1 network error'));
    });

    // Stale C1 error must NOT be published into C2!
    expect(renderer.root.findAllByProps({ children: 'Stale C1 network error' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ role: 'alert' }).length).toBe(0);

    // Stale C1 rejection must NOT clear loading for C2!
    expect(renderer.root.findAllByProps({ children: '加载项目列表中…' }).length).toBeGreaterThan(0);

    // Now C2 fetch resolves successfully
    await act(async () => {
      deferredFetchC2.resolve(mockProjects);
    });

    // C2 is rendered without error and loading cleared
    expect(renderer.root.findAllByProps({ children: '已关联 1 个项目' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ children: '加载项目列表中…' }).length).toBe(0);
  });

  it('deleted-project refresh: missing project is removed from actionable scope and not resubmitted on mutation', async () => {
    // Initial backend projects: [A, B]
    const initialProjects: Project[] = [mockProjects[0]!, mockProjects[1]!];
    // Backend projects after A is deleted: [B, C]
    const refreshedProjects: Project[] = [mockProjects[1]!, mockProjects[2]!];

    let currentFetched = initialProjects;
    let currentConv = makeConversation('c-1', ['p-a', 'p-b'], '会话 1');

    const setProjectIds = vi.fn(async (_id: string, projectIds: string[]) => {
      currentConv = makeConversation('c-1', projectIds);
      return currentConv;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => currentFetched}
        />,
      );
    });

    // Start with [A, B] selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);
    expect(renderer.root.findAllByProps({ children: '已关联 2 个项目' }).length).toBe(1);
    expect(renderer.root.findByProps({ 'aria-label': '移除 全栈架构设计' })).toBeDefined();

    // Trigger refresh after project A is deleted in backend
    currentFetched = refreshedProjects;
    const refreshBtn = renderer.root.findByProps({ 'aria-label': '刷新项目列表' });
    await act(async () => {
      refreshBtn.props.onClick();
    });

    // 1. Verify A immediately disappears and is not actionable
    expect(renderer.root.findAllByProps({ 'aria-label': '移除 全栈架构设计' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'aria-label': '加入 全栈架构设计' }).length).toBe(0);

    // 2. Selected effective scope becomes [B]
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ children: '已关联 1 个项目' }).length).toBe(1);
    expect(renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' })).toBeDefined();

    // Project C is available to join
    const addC = renderer.root.findByProps({ 'aria-label': '加入 算法高频精讲' });
    expect(addC).toBeDefined();

    // 3. Mutate: click to add C
    await act(async () => {
      addC.props.onClick();
    });

    // Outgoing full scope replacement must be [B, C], strictly NOT resubmitting deleted A
    expect(setProjectIds).toHaveBeenCalledTimes(1);
    expect(setProjectIds).toHaveBeenCalledWith('c-1', ['p-b', 'p-c']);
    expect(setProjectIds.mock.calls[0]![1]).not.toContain('p-a');

    // 4. Verify no lasting optimistic update before parent prop update
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(1);

    // Parent updates prop with returned state
    await act(async () => {
      renderer.update(
        <ConversationProjectScopeDrawer
          isOpen={true}
          onClose={vi.fn()}
          activeConversation={currentConv}
          saveHistory={true}
          setProjectIds={setProjectIds}
          fetchProjectsOverride={async () => currentFetched}
        />,
      );
    });

    // Now both B and C are selected
    expect(renderer.root.findAllByProps({ children: '已选' }).length).toBe(2);
    expect(renderer.root.findAllByProps({ children: '已关联 2 个项目' }).length).toBe(1);
    expect(renderer.root.findByProps({ 'aria-label': '移除 机器学习实战' })).toBeDefined();
    expect(renderer.root.findByProps({ 'aria-label': '移除 算法高频精讲' })).toBeDefined();
  });
});
