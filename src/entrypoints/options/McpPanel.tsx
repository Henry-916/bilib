import { useCallback, useEffect, useRef, useState } from 'react';
import { send } from '@/core/messaging';
import type { McpServer } from '@/mcp/types';
import type { McpStatus } from '@/mcp/client';

/**
 * MCP server settings.
 *
 * All the real work happens in the background worker — this page only edits
 * the config and asks it to connect, test or disconnect. Tokens never come
 * back here; the worker keeps them in its own storage key.
 */

/** How long to keep polling after opening the consent tab. */
const AUTH_POLL_MS = 2_000;
const AUTH_POLL_LIMIT = 150; // five minutes

export function McpPanel({
  servers,
  onChange,
}: {
  servers: McpServer[];
  onChange: (next: McpServer[]) => void;
}) {
  const serversRef = useRef(servers);
  serversRef.current = servers;

  const add = () => {
    onChange([
      ...servers,
      {
        id: crypto.randomUUID(),
        name: '新服务器',
        url: '',
        authMode: 'oauth',
        token: '',
        enabled: true,
        toolPrefix: '',
        allowTools: null,
        confirmMode: 'writes',
        maxResultChars: 8_000,
      },
    ]);
  };

  /**
   * Dropping a server from the list is not enough: the worker holds its OAuth
   * tokens, its cached tool table and — the part that outlives this page — a
   * session declarativeNetRequest rule stripping `Origin` from every request
   * to that host. Only `MCP_DISCONNECT` can take those down, and once the id
   * is gone from settings nothing else can ever find them again.
   */
  const removeServer = async (server: McpServer) => {
    try {
      await send({ type: 'MCP_DISCONNECT', serverId: server.id });
    } catch (error) {
      // Removing from the config still has to happen — a worker that was
      // asleep leaves no rule installed anyway.
      console.error('[vsub/mcp] could not disconnect before removing', error);
    }
    // Read the list again rather than the array captured at render: the
    // disconnect round trip is long enough for the user to have edited another
    // server, and filtering the stale copy would silently revert that edit.
    onChange(serversRef.current.filter((s) => s.id !== server.id));
  };

  return (
    <div className="space-y-3">
      {servers.map((server) => (
        <ServerCard
          key={server.id}
          server={server}
          onPatch={(patch) =>
            onChange(servers.map((s) => (s.id === server.id ? { ...s, ...patch } : s)))
          }
          onRemove={() => void removeServer(server)}
        />
      ))}
      <button
        type="button"
        className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
        onClick={add}
      >
        + 添加 MCP 服务器
      </button>
    </div>
  );
}

function ServerCard({
  server,
  onPatch,
  onRemove,
}: {
  server: McpServer;
  onPatch: (patch: Partial<McpServer>) => void;
  onRemove: () => void;
}) {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setStatus(await send({ type: 'MCP_STATUS', serverId: server.id }));
  }, [server.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Polling stops when the component goes away — the user closing the options
  // page mid-authorization must not leave a timer running against a dead tree.
  const polling = useRef<number | null>(null);
  useEffect(() => () => {
    if (polling.current != null) clearInterval(polling.current);
  }, []);

  /**
   * Waits for the authorization the consent tab is doing.
   *
   * `authorizedFresh` rather than `authorized`: a token left over from an
   * earlier attempt would otherwise make the very first poll report success,
   * and the next call would fail on a dead credential.
   */
  const pollForAuth = () => {
    let ticks = 0;
    if (polling.current != null) clearInterval(polling.current);
    polling.current = window.setInterval(() => {
      ticks++;
      void send({ type: 'MCP_STATUS', serverId: server.id }).then((next) => {
        setStatus(next);
        if (next.authorizedFresh) {
          clearInterval(polling.current!);
          polling.current = null;
          setBusy(null);
          setMessage({ ok: true, text: '授权成功，点「测试」拉取工具列表。' });
        } else if (ticks >= AUTH_POLL_LIMIT) {
          clearInterval(polling.current!);
          polling.current = null;
          setBusy(null);
          setMessage({ ok: false, text: '等太久了，没等到授权完成。' });
        }
      });
    }, AUTH_POLL_MS);
  };

  /**
   * Every button here is disabled while `busy` is set, so a rejected message
   * that skips `setBusy(null)` locks the card until the page is reloaded. The
   * worker restarting mid-click is enough to cause it.
   */
  const describeError = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  const connect = async () => {
    setBusy('connect');
    setMessage(null);
    try {
      const result = await send({ type: 'MCP_CONNECT', server });
      if (!result.ok) {
        setBusy(null);
        setMessage({ ok: false, text: result.error });
        return;
      }
      if (result.pending) {
        setMessage({ ok: true, text: '已打开授权页，完成后回到这里。' });
        pollForAuth();
        return;
      }
      setBusy(null);
      setMessage({ ok: true, text: `连接成功，拿到 ${result.toolCount ?? 0} 个工具。` });
      void refresh();
    } catch (error: unknown) {
      setBusy(null);
      setMessage({ ok: false, text: `连接失败：${describeError(error)}` });
    }
  };

  const test = async () => {
    setBusy('test');
    setMessage(null);
    try {
      const result = await send({ type: 'MCP_TEST', server });
      setMessage(
        result.ok
          ? { ok: true, text: `连接正常，拿到 ${result.toolCount ?? 0} 个工具。` }
          : { ok: false, text: result.error },
      );
      void refresh();
    } catch (error: unknown) {
      setMessage({ ok: false, text: `测试失败：${describeError(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      await send({ type: 'MCP_DISCONNECT', serverId: server.id });
      setMessage({ ok: true, text: '已断开，token 和工具缓存都清掉了。' });
      void refresh();
    } catch (error: unknown) {
      setMessage({ ok: false, text: `断开失败：${describeError(error)}` });
    } finally {
      setBusy(null);
    }
  };

  const toggleTool = (name: string, on: boolean) => {
    // null means "everything", so the first untick has to materialise the
    // full list before removing one from it.
    const base = server.allowTools ?? (status?.tools ?? []).map((t) => t.name);
    onPatch({ allowTools: on ? [...new Set([...base, name])] : base.filter((n) => n !== name) });
  };

  return (
    <div className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-900/50">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`mcp-server-${server.id}-enabled`} className="flex shrink-0 cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            id={`mcp-server-${server.id}-enabled`}
            name={`mcp-server-${server.id}-enabled`}
            checked={server.enabled}
            onChange={(e) => onPatch({ enabled: e.target.checked })}
            title="在对话里启用这台服务器的工具"
          />
          <span className="text-xs text-neutral-500 dark:text-neutral-400">启用</span>
        </label>
        <input
          id={`mcp-server-${server.id}-name`}
          name={`mcp-server-${server.id}-name`}
          className="min-w-0 flex-1 basis-40 rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium dark:border-neutral-700 dark:bg-neutral-800"
          aria-label="MCP 服务器名称"
          value={server.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          placeholder="名称"
        />
        <button
          type="button"
          className="shrink-0 text-xs text-red-600 transition hover:underline dark:text-red-400"
          onClick={onRemove}
        >
          删除
        </button>
      </div>

      <label htmlFor={`mcp-server-${server.id}-url`} className="block">
        <span className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400">
          服务器地址
        </span>
        <input
          id={`mcp-server-${server.id}-url`}
          name={`mcp-server-${server.id}-url`}
          className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-800"
          value={server.url}
          onChange={(e) => onPatch({ url: e.target.value })}
          placeholder="https://mcp.example.com/mcp"
        />
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label htmlFor={`mcp-server-${server.id}-auth-mode`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400">
          <span className="mb-1 block">认证方式</span>
          <select
            id={`mcp-server-${server.id}-auth-mode`}
            name={`mcp-server-${server.id}-auth-mode`}
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            value={server.authMode}
            onChange={(e) => onPatch({ authMode: e.target.value as McpServer['authMode'] })}
          >
            <option value="oauth">OAuth</option>
            <option value="bearer">Bearer token</option>
            <option value="none">不需要</option>
          </select>
        </label>

        <label htmlFor={`mcp-server-${server.id}-confirm-mode`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400">
          <span className="mb-1 block">执行前确认</span>
          <select
            id={`mcp-server-${server.id}-confirm-mode`}
            name={`mcp-server-${server.id}-confirm-mode`}
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            value={server.confirmMode}
            onChange={(e) => onPatch({ confirmMode: e.target.value as McpServer['confirmMode'] })}
          >
            <option value="writes">写操作</option>
            <option value="all">每次都问</option>
            <option value="none">从不</option>
          </select>
        </label>

        <label htmlFor={`mcp-server-${server.id}-tool-prefix`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400">
          <span className="mb-1 block">工具名前缀</span>
          <input
            id={`mcp-server-${server.id}-tool-prefix`}
            name={`mcp-server-${server.id}-tool-prefix`}
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            value={server.toolPrefix}
            onChange={(e) => onPatch({ toolPrefix: e.target.value })}
            placeholder="notion"
          />
        </label>
      </div>

      {server.authMode === 'bearer' && (
        <label htmlFor={`mcp-server-${server.id}-token`} className="block">
          <span className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400">Token</span>
          <input
            type="password"
            id={`mcp-server-${server.id}-token`}
            name={`mcp-server-${server.id}-token`}
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-800"
            value={server.token}
            onChange={(e) => onPatch({ token: e.target.value })}
          />
        </label>
      )}

      {status?.authExpiredAt != null && (
        <p
          role="status"
          aria-live="polite"
          className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
        >
          上次调用时这台服务器拒绝了认证，重新连接一次。
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-600 dark:hover:bg-neutral-800"
          onClick={() => void connect()}
          disabled={busy != null || !server.url}
        >
          {busy === 'connect' ? '等待授权…' : server.authMode === 'oauth' ? '连接并授权' : '连接'}
        </button>
        <button
          type="button"
          className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-600 dark:hover:bg-neutral-800"
          onClick={() => void test()}
          disabled={busy != null || !server.url}
        >
          {busy === 'test' ? '测试中…' : '测试'}
        </button>
        <button
          type="button"
          className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-600 dark:hover:bg-neutral-800"
          onClick={() => void disconnect()}
          disabled={busy != null}
        >
          断开
        </button>
        <span role="status" aria-live="polite" className="text-neutral-500 dark:text-neutral-400">
          {status?.authorized ? '已授权' : '未授权'} · {status?.toolCount ?? 0} 个工具
        </span>
      </div>

      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          aria-live={message.ok ? 'polite' : 'assertive'}
          aria-atomic="true"
          className={`text-xs ${
            message.ok ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'
          }`}
        >
          {message.text}
        </p>
      )}

      {(status?.tools.length ?? 0) > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-neutral-500 dark:text-neutral-400">
            选择要给模型用的工具（不勾就是全都给）
          </summary>
          <ul className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
            {status!.tools.map((tool) => {
              const toolId = `mcp-server-${server.id}-tool-${tool.name}`;
              return (
                <li key={tool.name}>
                  <label htmlFor={toolId} className="flex items-start gap-1.5">
                    <input
                      type="checkbox"
                      id={toolId}
                      name={toolId}
                      className="mt-1"
                      checked={server.allowTools == null || server.allowTools.includes(tool.name)}
                      onChange={(e) => toggleTool(tool.name, e.target.checked)}
                    />
                    <span>
                      <span className="font-mono">{tool.name}</span>
                      {tool.write && (
                        <span className="ml-1 rounded bg-amber-100 px-1 text-amber-800 dark:bg-amber-900 dark:text-amber-200">
                          写
                        </span>
                      )}
                      <span className="block text-neutral-500 dark:text-neutral-400">
                        {tool.description}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}
