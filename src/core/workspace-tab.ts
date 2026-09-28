/**
 * The toolbar icon's right-click menu carries 打开工作区. Chrome lists extension
 * items there only with the `contextMenus` permission and `contexts: ['action']`.
 */
export const OPEN_WORKSPACE_MENU_ID = 'open-workspace';

export function registerActionMenu(): void {
  // onInstalled also fires on every reload of an unpacked build; clearing first
  // keeps a second create() from failing on the duplicate id.
  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus.create({
      id: OPEN_WORKSPACE_MENU_ID,
      title: '打开工作区',
      contexts: ['action'],
    });
  });
}

/** Focuses an existing workspace tab, or opens one. */
export async function openWorkspaceTab(): Promise<void> {
  const url = chrome.runtime.getURL('workspace.html');
  const [existing] = await chrome.tabs.query({ url: `${url}*` });
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {
      // The tab is already active; a window that will not take focus is not worth failing over.
    });
    return;
  }
  await chrome.tabs.create({ url });
}
