import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // WXT hardwires the `@` alias to srcDir, so the source lives under src/
  // rather than fighting it with a custom alias.
  srcDir: 'src',
  manifest: {
    name: 'vSub Agent',
    description: 'AI agent for video subtitles — ask, summarize, and jump around any video.',
    permissions: [
      'storage',
      'sidePanel',
      'tabs',
      'activeTab',
      'scripting',
      'declarativeNetRequestWithHostAccess',
    ],
    host_permissions: ['https://*/*', 'http://*/*'],
    side_panel: { default_path: 'sidepanel.html' },
    action: {},
    web_accessible_resources: [
      { matches: ['<all_urls>'], resources: ['injected.js'] },
    ],
  },
});
