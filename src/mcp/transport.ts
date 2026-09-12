import { ensureOriginRule, isForgingOrigin, retryAsSameOrigin } from './dnr';
import { authHeader, refreshAccessToken } from './oauth';
import { clearAuthExpired } from './runtime';
import type { McpServer } from './types';
import { deadline, MCP_REQUEST_TIMEOUT_MS } from '@/core/net';

/**
 * Streamable HTTP transport for MCP: JSON-RPC over POST, where the answer
 * comes back either as JSON or as an SSE stream.
 */

const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'vSub Agent', version: '0.1.0' };

const sessionIds: Record<string, string> = {};
const handshaken: Record<string, boolean> = {};
let nextRpcId = 1;

/** Thrown for a 401, so callers can tell "re-authorize" from "it broke". */
export class McpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpAuthError';
  }
}

interface RpcMessage {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * Picks the message with the id we asked about out of an SSE body.
 *
 * The deadline and the caller's signal have to reach in here too. A server
 * that accepts the POST and then never emits the matching id would otherwise
 * hold this read open forever: the tool call never settles, the agent's
 * `Promise.all` never resolves, and Stop has nothing it can cancel — exactly
 * the hang the timeouts exist to prevent.
 */
async function readSseForId(
  response: Response,
  wantId: number,
  signal?: AbortSignal,
): Promise<RpcMessage | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = '';

  const limit = deadline(MCP_REQUEST_TIMEOUT_MS, signal);
  const failure = () =>
    limit.timedOut()
      ? new Error(`MCP 服务器 ${MCP_REQUEST_TIMEOUT_MS / 1000} 秒内没有返回这次调用的结果。`)
      : (limit.signal.reason ?? new DOMException('已中止', 'AbortError'));

  const read = async () => {
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          if (limit.signal.aborted) {
            reject(failure());
            return;
          }
          onAbort = () => reject(failure());
          limit.signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      if (onAbort) limit.signal.removeEventListener('abort', onAbort);
    }
  };

  try {
    for (;;) {
      const chunk = await read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });

      for (;;) {
        const idx = buffer.search(/\r?\n\r?\n/);
        if (idx === -1) break;
        const separator = /^\r?\n\r?\n/.exec(buffer.slice(idx))![0];
        const rawEvent = buffer.slice(0, idx);
        buffer = buffer.slice(idx + separator.length);

        const data = rawEvent
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''));
        if (data.length === 0) continue;

        let payload: unknown;
        try {
          payload = JSON.parse(data.join('\n'));
        } catch {
          continue;
        }
        const list = (Array.isArray(payload) ? payload : [payload]) as RpcMessage[];
        const hit = list.find((m) => m?.id === wantId);
        if (hit) return hit;
      }
    }
  } finally {
    limit.dispose();
    try {
      await reader.cancel();
    } catch {
      // Already closed.
    }
  }

  throw new Error(`SSE 流结束了，但没收到 id=${wantId} 的响应。`);
}

/**
 * One JSON-RPC call. Notifications (no id) resolve to null.
 *
 * A 401 is retried once after refreshing the token; a 404 means the session
 * expired, so the handshake is redone and the call repeated.
 */
export async function rpc(
  server: McpServer,
  method: string,
  params?: unknown,
  options: {
    notification?: boolean;
    signal?: AbortSignal;
    /**
     * Set while running inside `doHandshake`. Without it the 404
     * session-expired branch below calls `handshake()` from inside the
     * handshake that is already running: `handshaken` is still false, so it
     * receives the very promise it is executing and awaits itself. That
     * deadlocks past every deadline, and because the promise never settles,
     * its `finally` never clears `handshakeInFlight` — bricking the server for
     * the rest of the worker's life.
     */
    inHandshake?: boolean;
  } = {},
): Promise<unknown> {
  const isNotification = options.notification === true;
  const id = isNotification ? undefined : nextRpcId++;
  const body = {
    jsonrpc: '2.0',
    method,
    ...(id != null ? { id } : {}),
    ...(params !== undefined ? { params } : {}),
  };

  const attempt = async (allowRetry: boolean): Promise<unknown> => {
    await ensureOriginRule(server);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
    };
    const auth = await authHeader(server);
    if (auth) headers['Authorization'] = auth;
    if (sessionIds[server.id]) headers['Mcp-Session-Id'] = sessionIds[server.id]!;

    // Both a deadline and the caller's own abort, and both have to outlast the
    // fetch: `fetch` resolves at the headers, while the JSON body read below is
    // where a stalled server actually hangs. Disposing at the headers left that
    // read with neither a timeout nor a way for Stop to reach it.
    const limit = deadline(MCP_REQUEST_TIMEOUT_MS, options.signal);
    const timeoutError = () =>
      new Error(`MCP 服务器 ${server.name || server.url} 超过 ${MCP_REQUEST_TIMEOUT_MS / 1000} 秒没有响应。`);

    let res: Response;
    try {
      res = await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: limit.signal,
      });
    } catch (error: unknown) {
      limit.dispose();
      if (limit.timedOut()) throw timeoutError();
      throw error;
    }

    try {
      const sid = res.headers.get('Mcp-Session-Id');
      if (sid) sessionIds[server.id] = sid;

      if (res.status === 401) {
        if (allowRetry && server.authMode === 'oauth' && (await refreshAccessToken(server))) {
          return attempt(false);
        }
        throw new McpAuthError('认证被拒绝，请到设置页重新连接这台 MCP 服务器。');
      }

      // Anything past that means the server accepted the credentials — a 403 or
      // a 500 included. If an "authorization expired" flag was set earlier, this
      // is the evidence that retires it. Not awaited: it must not slow the call.
      void clearAuthExpired(server.id);

      if (res.status === 404 && allowRetry && sessionIds[server.id] && !options.inHandshake) {
        // Session expired: drop it, shake hands again, repeat.
        delete sessionIds[server.id];
        delete handshaken[server.id];
        await handshake(server);
        return attempt(false);
      }

      if (!res.ok) {
        const text = await res.text();

        // Origin refused. Fall back once from "remove the header" to "forge the
        // server's own origin".
        //
        // There is deliberately no further fallback that widens the rule's tab
        // scope. That existed once and traded away real safety: with the scope
        // widened *and* the Origin forged, every page request to that domain
        // would be disguised as same-origin, and the trigger (403 plus "invalid
        // origin") is entirely the server's to send. tabIds:[-1] works in
        // Chrome; failing loudly here is the better outcome.
        if (res.status === 403 && /invalid origin/i.test(text)) {
          if (allowRetry && !isForgingOrigin(server.id)) {
            await retryAsSameOrigin(server);
            return attempt(false);
          }
          throw new Error(
            '服务器拒绝了请求的 Origin，改写规则没生效。多半是 declarativeNetRequest 的 session ' +
              '规则没匹配上 service worker 发出的 fetch。先确认扩展是「彻底移除后重新加载」过的' +
              '（刷新按钮不重读 manifest），再看后台控制台里的 Origin 规则日志。',
          );
        }
        throw new Error(`MCP 请求失败（HTTP ${res.status}）：${text.slice(0, 300)}`);
      }

      if (isNotification || res.status === 202) return null;

      const contentType = (res.headers.get('Content-Type') ?? '').toLowerCase();
      let message: RpcMessage | null;
      if (contentType.includes('text/event-stream')) {
        message = await readSseForId(res, id!, options.signal);
      } else {
        const parsed = (await res.json()) as RpcMessage | RpcMessage[];
        message = Array.isArray(parsed) ? (parsed.find((m) => m.id === id) ?? null) : parsed;
      }

      if (!message) throw new Error('MCP 返回了空响应。');
      if (message.error) {
        throw new Error(`MCP 错误 ${message.error.code}：${message.error.message}`);
      }
      return message.result;
    } catch (error: unknown) {
      if (limit.timedOut()) throw timeoutError();
      throw error;
    } finally {
      limit.dispose();
    }
  };

  return attempt(true);
}

/**
 * In-flight handshakes, so parallel tool calls share one.
 *
 * `handshaken` is only set after both round trips, so two concurrent
 * `callTool`s on a cold worker would each send `initialize`. The server issues
 * two sessions, `sessionIds` keeps whichever replied last, and one
 * `notifications/initialized` then goes out under the other session's id.
 */
const handshakeInFlight: Record<string, Promise<void> | undefined> = {};

export function handshake(server: McpServer): Promise<void> {
  if (handshaken[server.id]) return Promise.resolve();

  const existing = handshakeInFlight[server.id];
  if (existing) return existing;

  // Deliberately bound to no caller's signal. The promise is shared, so
  // adopting the first caller's abort meant that caller pressing Stop failed
  // every other tool call waiting on the same handshake, for a reason that had
  // nothing to do with them. Its own request deadline still applies.
  const attempt = doHandshake(server).finally(() => {
    // Only if it is still ours: `resetSession` can clear the entry mid-flight
    // and a newer handshake may already have claimed the slot. Deleting that
    // one would let two `initialize` calls run at once again.
    if (handshakeInFlight[server.id] === attempt) delete handshakeInFlight[server.id];
  });
  handshakeInFlight[server.id] = attempt;
  return attempt;
}

async function doHandshake(server: McpServer): Promise<void> {
  await rpc(
    server,
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
    { inHandshake: true },
  );
  await rpc(server, 'notifications/initialized', undefined, {
    notification: true,
    inHandshake: true,
  });
  handshaken[server.id] = true;
}

/** Forces the next call to shake hands again. */
export function resetSession(serverId: string): void {
  delete handshaken[serverId];
  delete sessionIds[serverId];
  delete handshakeInFlight[serverId];
}
