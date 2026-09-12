import type { ToolSchema } from '@/llm/openai-compat';
import { removeOriginRule } from './dnr';
import { beginAuthorize } from './oauth';
import { forgetServer, markAuthExpired, saveRuntime, serverState } from './runtime';
import { handshake, McpAuthError, resetSession, rpc } from './transport';
import { isWriteTool, type ToolAnnotations } from './write-heuristic';
import {
  DEFAULT_MAX_RESULT_CHARS,
  normalizeServer,
  type McpServer,
  type McpTool,
} from './types';

/**
 * The MCP surface the rest of the extension uses: turn configured servers into
 * OpenAI tool schemas, and dispatch a call back to whichever server owns it.
 */

const TOOLS_TTL_MS = 12 * 60 * 60 * 1000;

interface IndexEntry {
  server: McpServer;
  mcpName: string;
  displayName: string;
  /** Kept from the tool table, which is long gone by dispatch time. */
  annotations: ToolAnnotations | null;
}

/** OpenAI tool name -> where to send it. Rebuilt by `getTools`. */
let toolIndex: Record<string, IndexEntry> = {};

const sanitize = (name: string) => String(name).replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * Short on purpose. The full name is capped at 64 characters, and the server
 * id is a UUID: defaulting to that left 26 characters for the tool itself, so
 * two long names from one server (`API-retrieve-a-…`, `API-post-search-…`)
 * truncated to the same string and the second was dropped as a "clash".
 */
const PREFIX_MAX = 12;

function prefixFor(server: McpServer): string {
  const chosen = sanitize(server.toolPrefix).replace(/^_+|_+$/g, '');
  if (chosen !== '') return chosen.slice(0, PREFIX_MAX);

  // The name is a better default than the id, but it is free text and may be
  // entirely non-ASCII, which sanitizes down to nothing.
  const fromName = sanitize(server.name).replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  return fromName === '' ? 'mcp' : fromName.slice(0, PREFIX_MAX);
}

function toOpenAiTool(server: McpServer, tool: McpTool): ToolSchema {
  return {
    type: 'function',
    function: {
      name: `${prefixFor(server)}__${sanitize(tool.name)}`.slice(0, 64),
      description: String(tool.description ?? tool.name ?? '').slice(0, 1024),
      parameters: tool.inputSchema ?? { type: 'object', properties: {} },
    },
  };
}

async function fetchTools(server: McpServer, force: boolean): Promise<McpTool[]> {
  const st = await serverState(server.id);
  if (!force && st.tools && st.toolsFetchedAt && Date.now() - st.toolsFetchedAt < TOOLS_TTL_MS) {
    return st.tools;
  }

  await handshake(server);
  const all: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = (await rpc(server, 'tools/list', cursor ? { cursor } : {})) as {
      tools?: McpTool[];
      nextCursor?: string;
    } | null;
    if (page?.tools) all.push(...page.tools);
    cursor = page?.nextCursor;
  } while (cursor);

  st.tools = all;
  st.toolsFetchedAt = Date.now();
  await saveRuntime();
  return all;
}

/**
 * Every enabled server's tools as OpenAI schemas.
 *
 * One broken server is skipped, never allowed to fail the whole chat.
 */
export async function getTools(rawServers: Array<Partial<McpServer>>): Promise<ToolSchema[]> {
  const out: ToolSchema[] = [];
  const index: Record<string, IndexEntry> = {};
  const failed = new Set<string>();

  const servers = rawServers.map(normalizeServer).filter((s) => s.enabled && s.url);

  for (const server of servers) {
    try {
      for (const tool of await fetchTools(server, false)) {
        if (server.allowTools && !server.allowTools.includes(tool.name)) continue;

        const schema = toOpenAiTool(server, tool);
        const existing = index[schema.function.name];
        if (existing) {
          // Two servers sharing a prefix, or — since the full name is capped at
          // 64 characters — two long tool names from the same server that
          // truncate alike. Never drop one quietly.
          const cause =
            existing.server.id === server.id
              ? `"${existing.mcpName}" and "${tool.name}" are the same once truncated to 64 characters`
              : `already taken by "${existing.server.name}"; give one of them a different tool prefix`;
          console.warn(`[vsub/mcp] tool name clash, skipping ${schema.function.name} — ${cause}.`);
          continue;
        }

        index[schema.function.name] = {
          server,
          mcpName: tool.name,
          displayName: `${server.name} · ${tool.name}`,
          annotations: tool.annotations ?? null,
        };
        out.push(schema);
      }
    } catch (error) {
      console.warn('[vsub/mcp] could not list tools, skipping server', server.id, error);
      failed.add(server.id);
    }
  }

  // Keep dispatch entries for servers that failed *this* round: another chat
  // may still be holding a tool list that includes them, and dropping them
  // would answer its next call with "unknown MCP tool". Only for the failures
  // — a server that listed successfully is authoritative, so a tool the user
  // just unticked stops working straight away.
  for (const [name, entry] of Object.entries(toolIndex)) {
    if (!index[name] && failed.has(entry.server.id)) index[name] = entry;
  }
  toolIndex = index;
  return out;
}

export const isMcpTool = (name: string) => toolIndex[name] != null;

export function describeTool(name: string): { display: string; write: boolean } | null {
  const entry = toolIndex[name];
  if (!entry) return null;
  return {
    display: entry.displayName,
    write: isWriteTool(entry.mcpName, entry.annotations),
  };
}

/** Whether this call has to be shown to the user before it runs. */
export function needsConfirm(name: string): boolean {
  const entry = toolIndex[name];
  if (!entry) return false;
  if (entry.server.confirmMode === 'none') return false;
  if (entry.server.confirmMode === 'all') return true;
  return isWriteTool(entry.mcpName, entry.annotations);
}

/** Truncates to `limit`, reporting the original length so the model can react. */
function clip(text: string, limit: number) {
  const s = String(text ?? '');
  return s.length <= limit
    ? { text: s, truncated: false, original: s.length }
    : { text: s.slice(0, limit), truncated: true, original: s.length };
}

/**
 * Runs one MCP tool call and returns the string the model will see.
 *
 * Confirmation is the caller's job — the agent loop has the port to ask on.
 * By the time this is called, the answer is yes.
 */
export async function callTool(
  name: string,
  rawArgs: string,
  signal?: AbortSignal,
): Promise<string> {
  const entry = toolIndex[name];
  if (!entry) return `Error: 未知的 MCP 工具 ${name}。`;

  let args: Record<string, unknown>;
  try {
    args = rawArgs.trim() === '' ? {} : (JSON.parse(rawArgs) as Record<string, unknown>);
  } catch {
    return `Error: ${name} 的参数不是合法 JSON。`;
  }

  const limit = entry.server.maxResultChars || DEFAULT_MAX_RESULT_CHARS;

  try {
    // Not optional, and not covered by `getTools`: a cached tool table skips
    // the listing call entirely, and `handshaken` lives in worker memory, which
    // MV3 throws away. Without this, the first call after an eviction is a
    // `tools/call` on a fresh HTTP session that was never initialised — and the
    // session-expired retry cannot rescue it, since that is gated on having a
    // session id we do not have. It is idempotent, so calling it always costs
    // nothing after the first time.
    await handshake(entry.server);

    const result = (await rpc(
      entry.server,
      'tools/call',
      { name: entry.mcpName, arguments: args },
      { signal },
    )) as {
      content?: Array<{ type: string; text?: string; resource?: { text?: string; uri?: string } }>;
      structuredContent?: unknown;
      isError?: boolean;
    } | null;

    let text = '';
    if (Array.isArray(result?.content)) {
      text = result.content
        .map((part) => {
          if (!part) return '';
          if (part.type === 'text') return part.text ?? '';
          if (part.type === 'resource') return part.resource?.text ?? part.resource?.uri ?? '';
          return `[${part.type}]`;
        })
        .filter(Boolean)
        .join('\n');
    }
    if (!text && result?.structuredContent) text = JSON.stringify(result.structuredContent);

    // The error branch reports truncation too: a long stack trace or a whole
    // 500 body can blow the limit, and without a note the model sees half a
    // sentence and invents a cause for it.
    const clipped = clip(text || (result?.isError ? '工具执行失败' : '(空结果)'), limit);
    const note = clipped.truncated
      ? `\n\n[只返回了前 ${limit} 个字符，原文约 ${clipped.original} 个。要后面的内容就换更精确的查询条件，或者用支持分页的参数再取一次。]`
      : '';

    return result?.isError ? `Error: ${clipped.text}${note}` : `${clipped.text}${note}`;
  } catch (error) {
    if (error instanceof McpAuthError) {
      await markAuthExpired(entry.server.id);
      const fix =
        entry.server.authMode === 'bearer'
          ? '检查这台服务器的 Token 填得对不对，改完点「测试」。'
          : '点这台服务器的「连接并授权」重新走一遍授权。';
      return `Error: 「${entry.server.name}」的认证被拒绝了。请打开扩展设置页 → MCP 服务器，${fix}弄好之后再让我试。`;
    }
    return `Error: ${clip((error as Error).message, 2000).text}`;
  }
}

/* ------------------------------------------------------- options page API */

export interface McpStatus {
  authorized: boolean;
  /** The token arrived after the current authorization began — see oauth.ts. */
  authorizedFresh: boolean;
  authExpiredAt: number | null;
  toolCount: number;
  toolsFetchedAt: number | null;
  tools: Array<{ name: string; description: string; write: boolean }>;
}

export async function status(serverId: string): Promise<McpStatus> {
  const st = await serverState(serverId);
  return {
    authorized: st.accessToken != null,
    authorizedFresh:
      st.accessToken != null &&
      st.tokenAt != null &&
      (!st.authorizeStartedAt || st.tokenAt >= st.authorizeStartedAt),
    authExpiredAt: st.authExpiredAt ?? null,
    toolCount: st.tools?.length ?? 0,
    toolsFetchedAt: st.toolsFetchedAt ?? null,
    tools: (st.tools ?? []).map((t) => ({
      name: t.name,
      description: String(t.description ?? '').slice(0, 200),
      // Computed here so the options page does not carry a second copy of the
      // classification rules.
      write: isWriteTool(t.name, t.annotations),
    })),
  };
}

/** The "connect" button: interactive authorization, or a plain test. */
export async function connect(
  raw: Partial<McpServer>,
): Promise<{ ok: true; pending?: boolean; toolCount?: number } | { ok: false; error: string }> {
  const server = normalizeServer(raw);
  if (!server.url) return { ok: false, error: '请先填写 MCP 服务器地址。' };

  try {
    if (server.authMode === 'oauth') {
      // Only opens the consent tab; the callback finishes the job. The options
      // page polls status() until authorizedFresh comes back true.
      await beginAuthorize(server);
      return { ok: true, pending: true };
    }
    return await test(raw);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/** The "test" button: handshake and force a fresh tool listing. */
export async function test(
  raw: Partial<McpServer>,
): Promise<{ ok: true; toolCount: number } | { ok: false; error: string }> {
  const server = normalizeServer(raw);
  if (!server.url) return { ok: false, error: '请先填写 MCP 服务器地址。' };

  resetSession(server.id);
  try {
    const tools = await fetchTools(server, true);
    return { ok: true, toolCount: tools.length };
  } catch (error) {
    if (error instanceof McpAuthError) await markAuthExpired(server.id);
    return { ok: false, error: (error as Error).message };
  }
}

/** Forgets a server's token, client registration, tool cache and Origin rule. */
export async function disconnect(serverId: string): Promise<void> {
  resetSession(serverId);
  await removeOriginRule(serverId);
  await forgetServer(serverId);
  for (const [name, entry] of Object.entries(toolIndex)) {
    if (entry.server.id === serverId) delete toolIndex[name];
  }
}
