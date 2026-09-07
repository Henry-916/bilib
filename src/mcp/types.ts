/**
 * MCP server configuration and the runtime state that goes with it.
 *
 * The config is part of `Settings` (the user edits it on the options page).
 * The runtime — OAuth tokens, the dynamically registered client id, the cached
 * tool table — lives under its own storage key: the options page saves an
 * explicit `Settings` object, so anything it does not know about would be
 * dropped on every save.
 */

export type AuthMode = 'oauth' | 'bearer' | 'none';

/** `writes` asks before anything that looks like it changes data. */
export type ConfirmMode = 'writes' | 'all' | 'none';

export interface McpServer {
  id: string;
  name: string;
  url: string;
  authMode: AuthMode;
  /** Static token, for `bearer`. Ignored otherwise. */
  token: string;
  enabled: boolean;
  /** Prepended to every tool name so two servers cannot collide. */
  toolPrefix: string;
  /**
   * null = every tool. An explicit array is a whitelist, and an empty one
   * really does mean "none" — falling back to "all" there would hand the model
   * exactly the tools the user just unticked.
   */
  allowTools: string[] | null;
  confirmMode: ConfirmMode;
  maxResultChars: number;
}

/** One MCP tool as the server describes it. */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null;
}

/** Per-server runtime state. Everything here is disposable. */
export interface ServerState {
  accessToken?: string | null;
  refreshToken?: string | null;
  expiresAt?: number | null;
  tokenAt?: number | null;
  authorizeStartedAt?: number | null;
  /** Set when a call came back 401, so the options page can say so. */
  authExpiredAt?: number | null;
  clientId?: string | null;
  clientIssuer?: string | null;
  clientRedirectUri?: string | null;
  tokenEndpoint?: string | null;
  authorizationEndpoint?: string | null;
  tools?: McpTool[];
  toolsFetchedAt?: number | null;
}

/** The half-finished authorization, parked across a worker eviction. */
export interface PendingAuth {
  state: string;
  verifier: string;
  clientId: string;
  serverId: string;
  serverUrl: string;
  redirectUri: string;
  tokenEndpoint: string;
  authorizationEndpoint: string;
  createdAt: number;
  tabId?: number;
}

export interface McpRuntime {
  servers: Record<string, ServerState>;
  pending?: PendingAuth | null;
}

export const DEFAULT_MAX_RESULT_CHARS = 8_000;

/** Fills in everything the options page may have left out. */
export function normalizeServer(s: Partial<McpServer>): McpServer {
  return {
    id: s.id ?? 'mcp',
    name: s.name || s.id || 'MCP',
    url: (s.url ?? '').trim(),
    authMode: s.authMode ?? (s.token ? 'bearer' : 'oauth'),
    token: (s.token ?? '').trim(),
    enabled: s.enabled !== false,
    toolPrefix: s.toolPrefix ?? '',
    allowTools: Array.isArray(s.allowTools) ? s.allowTools : null,
    confirmMode:
      s.confirmMode === 'all' || s.confirmMode === 'none' ? s.confirmMode : 'writes',
    maxResultChars:
      Number(s.maxResultChars) > 0
        ? Math.min(Number(s.maxResultChars), 100_000)
        : DEFAULT_MAX_RESULT_CHARS,
  };
}
