import type { McpRuntime, ServerState } from './types';

/**
 * Runtime state for MCP servers: tokens, the registered client id, the cached
 * tool table. Deliberately separate from `Settings` — see `types.ts`.
 */

const RUNTIME_KEY = 'mcp-runtime';

let cache: McpRuntime | null = null;
let loading: Promise<McpRuntime> | null = null;

export async function loadRuntime(): Promise<McpRuntime> {
  if (cache) return cache;
  // Deduplicated on purpose: two cold callers awaiting storage.get separately
  // each get their own object, the later write wins, and whatever the first
  // one was holding becomes an orphan that can never be saved.
  if (loading) return loading;

  loading = (async () => {
    const got = await chrome.storage.local.get(RUNTIME_KEY);
    const raw = got[RUNTIME_KEY] as McpRuntime | undefined;
    cache = raw && typeof raw === 'object' ? { servers: raw.servers ?? {}, pending: raw.pending ?? null } : { servers: {} };
    return cache;
  })();

  try {
    return await loading;
  } finally {
    loading = null;
  }
}

export async function saveRuntime(): Promise<void> {
  if (!cache) return;
  await chrome.storage.local.set({ [RUNTIME_KEY]: cache });
}

export async function serverState(serverId: string): Promise<ServerState> {
  const rt = await loadRuntime();
  rt.servers[serverId] ??= {};
  return rt.servers[serverId];
}

export async function forgetServer(serverId: string): Promise<void> {
  const rt = await loadRuntime();
  delete rt.servers[serverId];
  await saveRuntime();
}

/**
 * Records that this server's authorization stopped working.
 *
 * The 401 happens inside a chat turn, where all the user sees is a red tool
 * step; nothing there suggests going to the options page. A timestamp lets
 * that page say so when it is next opened.
 */
export async function markAuthExpired(serverId: string): Promise<void> {
  try {
    const st = await serverState(serverId);
    st.authExpiredAt = Date.now();
    await saveRuntime();
  } catch (error) {
    console.warn('[vsub/mcp] could not record the expired authorization', error);
  }
}

/**
 * Clears that flag. Any request the server did *not* reject is evidence.
 *
 * Clearing it only where a new token is obtained is not enough: a one-off 401
 * (the server hiccuping) sets the flag while the stored token is still valid,
 * so `authHeader` keeps returning it, the refresh path never runs, and the
 * options page shows a permanent lie.
 */
export async function clearAuthExpired(serverId: string): Promise<void> {
  try {
    const st = await serverState(serverId);
    if (!st.authExpiredAt) return;
    st.authExpiredAt = null;
    await saveRuntime();
  } catch {
    // Next request gets another chance.
  }
}
