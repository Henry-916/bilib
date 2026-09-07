import type { McpServer } from './types';

/**
 * Stripping the `Origin` header off requests to an MCP server.
 *
 * Chrome attaches `Origin: chrome-extension://<id>` to every fetch the
 * extension makes, and an MCP server's DNS-rebinding protection rejects it
 * (Notion answers 403 "Invalid Origin"). `fetch` cannot override the header —
 * it is a forbidden one — so it has to be rewritten in flight with
 * declarativeNetRequest.
 *
 * Removed rather than forged: a command-line MCP client sends no Origin at
 * all, so that is what the server is built to expect.
 */

const ruleIdByServer: Record<string, number> = {};
/**
 * Which origin each server's installed rule currently matches.
 *
 * Keyed by origin rather than a plain "done" flag: editing a server's address
 * would otherwise leave the rule pointed at the old host, and every request to
 * the new one would keep its Origin header and be refused — with nothing in
 * this session able to notice.
 */
const installedFor: Record<string, string> = {};
const mode: Record<string, 'remove' | 'set'> = {};

/**
 * Allocates a session-rule id for a server.
 *
 * The hash cannot be the id directly: there are only 900 slots here, and when
 * two servers collide the second one's `removeRuleIds: [id]` deletes the
 * first one's rule — which `installedFor` still believes is in place, so it is
 * never put back. That shows up as one server mysteriously 403ing. The hash
 * is only a starting point; collisions probe forward and the result is
 * remembered.
 */
function ruleIdFor(serverId: string): number {
  const existing = ruleIdByServer[serverId];
  if (existing) return existing;

  let h = 0;
  for (let i = 0; i < serverId.length; i++) h = (h * 31 + serverId.charCodeAt(i)) >>> 0;

  const taken = new Set(Object.values(ruleIdByServer));
  for (let n = 0; n < 900; n++) {
    // 9000..9899, clear of any other rules the extension might add.
    const id = 9000 + ((h + n) % 900);
    if (!taken.has(id)) {
      ruleIdByServer[serverId] = id;
      return id;
    }
  }
  throw new Error('MCP session 规则 ID 用尽了（同时配置了 900 台服务器？）');
}

export async function ensureOriginRule(server: McpServer): Promise<void> {
  let origin: string;
  try {
    origin = new URL(server.url).origin;
  } catch {
    return;
  }
  if (installedFor[server.id] === origin) return;

  if (!chrome.declarativeNetRequest?.updateSessionRules) {
    // Never fail silently here — an earlier version returned quietly and cost
    // a debugging round trip.
    console.warn(
      '[vsub/mcp] chrome.declarativeNetRequest is unavailable — Chrome did not accept the ' +
        'declarativeNetRequestWithHostAccess permission (remove the extension and load it ' +
        'again). The Origin header cannot be rewritten, so MCP servers that check it will ' +
        'refuse every request.',
    );
    installedFor[server.id] = origin;
    return;
  }

  try {
    const id = ruleIdFor(server.id);

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [
        {
          id,
          priority: 1,
          action: {
            type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
            requestHeaders: [
              mode[server.id] === 'set'
                ? {
                    header: 'origin',
                    operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
                    value: origin,
                  }
                : {
                    header: 'origin',
                    operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation,
                  },
            ],
          },
          condition: {
            // By domain rather than urlFilter: one less string-anchoring
            // mistake to make. resourceTypes is deliberately wide — which type
            // a service worker's fetch is filed under differs between Chrome
            // versions, and pinning it to xmlhttprequest once matched nothing.
            requestDomains: [new URL(server.url).hostname],
            resourceTypes: [
              'xmlhttprequest',
              'other',
              'sub_frame',
              'websocket',
            ] as chrome.declarativeNetRequest.ResourceType[],
            // -1 is tabs.TAB_ID_NONE: requests that come from no tab, i.e. the
            // service worker's own. Unconditional, and there is no fallback
            // that drops it — this is the only thing keeping the rewrite off
            // ordinary page requests. Without it, every page request to the
            // same domain loses its Origin, which for a local MCP server means
            // turning off a layer of CSRF protection for all of 127.0.0.1.
            tabIds: [-1],
          },
        },
      ],
    });
    installedFor[server.id] = origin;
  } catch (error) {
    // Left unmarked on purpose, so the next call tries again: a session-rule
    // write can fail transiently, and marking it done would strand the server
    // on 403 for the rest of the session.
    console.warn('[vsub/mcp] could not install the Origin rule', error);
  }
}

/**
 * Switches to forging the server's own origin and reinstalls.
 *
 * Called only when the server explicitly rejected the request for its Origin.
 */
export async function retryAsSameOrigin(server: McpServer): Promise<void> {
  mode[server.id] = 'set';
  delete installedFor[server.id];
  await ensureOriginRule(server);
}

export const isForgingOrigin = (serverId: string) => mode[serverId] === 'set';

/**
 * Drops a server's rule.
 *
 * Without this, deleting a server leaves its rule rewriting requests to that
 * domain for the rest of the browser session with no way left to turn it off.
 */
export async function removeOriginRule(serverId: string): Promise<void> {
  const id = ruleIdByServer[serverId];
  if (id && chrome.declarativeNetRequest?.updateSessionRules) {
    try {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
    } catch (error) {
      console.warn('[vsub/mcp] could not remove the Origin rule', error);
    }
  }
  delete ruleIdByServer[serverId];
  delete installedFor[serverId];
  delete mode[serverId];
}
