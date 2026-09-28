import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPEN_WORKSPACE_MENU_ID, openWorkspaceTab, registerActionMenu } from './workspace-tab';

const URL = 'chrome-extension://abc/workspace.html';

function stubChrome(tabs: Array<{ id?: number; windowId: number }>) {
  const chromeMock = {
    runtime: { getURL: vi.fn(() => URL) },
    tabs: {
      query: vi.fn(async () => tabs),
      update: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
    },
    windows: { update: vi.fn(async () => ({})) },
    contextMenus: {
      removeAll: vi.fn((done: () => void) => done()),
      create: vi.fn(),
    },
  };
  vi.stubGlobal('chrome', chromeMock);
  return chromeMock;
}

describe('workspace tab', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('registers 打开工作区 on the toolbar icon menu, replacing any earlier copy', () => {
    const chromeMock = stubChrome([]);
    registerActionMenu();
    expect(chromeMock.contextMenus.removeAll).toHaveBeenCalledTimes(1);
    expect(chromeMock.contextMenus.create).toHaveBeenCalledWith({
      id: OPEN_WORKSPACE_MENU_ID,
      title: '打开工作区',
      contexts: ['action'],
    });
  });

  it('focuses an open workspace tab instead of opening another', async () => {
    const chromeMock = stubChrome([{ id: 7, windowId: 2 }]);
    await openWorkspaceTab();
    expect(chromeMock.tabs.query).toHaveBeenCalledWith({ url: `${URL}*` });
    expect(chromeMock.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect(chromeMock.windows.update).toHaveBeenCalledWith(2, { focused: true });
    expect(chromeMock.tabs.create).not.toHaveBeenCalled();
  });

  it('opens the workspace when none is open', async () => {
    const chromeMock = stubChrome([]);
    await openWorkspaceTab();
    expect(chromeMock.tabs.create).toHaveBeenCalledWith({ url: URL });
  });
});
