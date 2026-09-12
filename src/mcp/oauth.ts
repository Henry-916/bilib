import { loadRuntime, saveRuntime, serverState } from './runtime';
import type { McpServer } from './types';

/**
 * OAuth 2.1 as a public client: metadata discovery, dynamic client
 * registration, PKCE. No client secret — there is nowhere in an extension to
 * keep one.
 */

const CLIENT_NAME = 'vSub Agent';

/** Fixed tail of the redirect URI; also the cheap test in the tab listener. */
export const CALLBACK_PATH = '/vsub-mcp-oauth';

interface AuthServerMeta {
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = new Uint8Array(bytes);
  let s = '';
  for (const byte of arr) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomToken = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

async function pkceChallenge(verifier: string): Promise<string> {
  return base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

/**
 * Where the authorization server sends the user back.
 *
 * Two dead ends led here, so they are worth writing down:
 *   1. `chrome.identity.getRedirectURL()` is simply undefined on some Chrome
 *      builds and configurations.
 *   2. An extension page (chrome-extension://.../callback.html) is blocked:
 *      Chrome refuses web-initiated navigations into extension pages and
 *      returns ERR_BLOCKED_BY_CLIENT even from web_accessible_resources.
 *
 * So it points at a path on the authorization server's own domain that does
 * not exist. It 404s, which does not matter — the code is read out of the
 * address bar by a `tabs.onUpdated` listener. The authorization code goes back
 * to whoever issued it and passes through no third party.
 */
const redirectUriFor = (meta: AuthServerMeta) =>
  new URL(meta.authorization_endpoint).origin + CALLBACK_PATH;

/** Walks RFC 9728 then RFC 8414 to find the authorization server for an MCP endpoint. */
export async function discoverAuthServer(mcpUrl: string): Promise<AuthServerMeta> {
  const u = new URL(mcpUrl);
  let issuer = u.origin;

  // The path-aware protected-resource document first, then the root one.
  for (const candidate of [
    `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`,
    `${u.origin}/.well-known/oauth-protected-resource`,
  ]) {
    try {
      const res = await fetch(candidate);
      if (!res.ok) continue;
      const meta = (await res.json()) as { authorization_servers?: string[] };
      const first = meta.authorization_servers?.[0];
      if (first) {
        issuer = first;
        break;
      }
    } catch {
      // Try the next one.
    }
  }

  const iu = new URL(issuer);
  const tail = iu.pathname === '/' ? '' : iu.pathname;
  for (const candidate of [
    `${iu.origin}/.well-known/oauth-authorization-server${tail}`,
    `${iu.origin}/.well-known/oauth-authorization-server`,
    `${iu.origin}/.well-known/openid-configuration${tail}`,
    `${iu.origin}/.well-known/openid-configuration`,
  ]) {
    try {
      const res = await fetch(candidate);
      if (!res.ok) continue;
      const meta = (await res.json()) as AuthServerMeta;
      if (meta.authorization_endpoint && meta.token_endpoint) {
        meta.issuer ??= issuer;
        return meta;
      }
    } catch {
      // Try the next one.
    }
  }

  throw new Error('找不到这台 MCP 服务器的 OAuth 授权服务器元数据。');
}

/** Dynamic client registration, cached per issuer and redirect URI. */
async function ensureClientId(serverId: string, meta: AuthServerMeta): Promise<string> {
  const st = await serverState(serverId);
  const redirect = redirectUriFor(meta);

  // Registration is bound to the redirect URI; if that changed, re-register.
  if (st.clientId && st.clientIssuer === meta.issuer && st.clientRedirectUri === redirect) {
    return st.clientId;
  }
  if (!meta.registration_endpoint) {
    throw new Error('这台服务器不支持动态客户端注册，请改用静态 Bearer token。');
  }

  const res = await fetch(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: (meta.scopes_supported ?? ['default']).join(' '),
    }),
  });
  if (!res.ok) {
    throw new Error(`客户端注册失败（HTTP ${res.status}）：${(await res.text()).slice(0, 300)}`);
  }

  const reg = (await res.json()) as { client_id?: string };
  if (!reg.client_id) throw new Error('客户端注册没有返回 client_id。');

  st.clientId = reg.client_id;
  st.clientIssuer = meta.issuer;
  st.clientRedirectUri = redirect;
  await saveRuntime();
  return reg.client_id;
}

/**
 * Step one: discover, register, park the PKCE state, open the consent tab.
 *
 * Deliberately does not await the user. The service worker can be evicted at
 * any moment and a Promise left hanging across that dies silently — which is
 * exactly how an earlier version came to spin forever. The state goes to disk
 * and the callback picks it up again.
 */
export async function beginAuthorize(server: McpServer): Promise<void> {
  const meta = await discoverAuthServer(server.url);
  const clientId = await ensureClientId(server.id, meta);
  const verifier = randomToken();
  const challenge = await pkceChallenge(verifier);
  const state = randomToken();
  const redirect = redirectUriFor(meta);

  const rt = await loadRuntime();
  rt.servers[server.id] ??= {};
  // The options page polls for a token *newer than this*, not merely for the
  // presence of one — otherwise a stale token from a previous authorization
  // makes the first poll report success and the next call fails on a dead one.
  //
  // The old token is deliberately not deleted here: if the user cancels on the
  // consent screen or just closes the tab, deleting it would have signed them
  // out for nothing, and it may well still work.
  rt.servers[server.id]!.authorizeStartedAt = Date.now();
  rt.pending = {
    state,
    verifier,
    clientId,
    serverId: server.id,
    serverUrl: server.url,
    redirectUri: redirect,
    tokenEndpoint: meta.token_endpoint,
    authorizationEndpoint: meta.authorization_endpoint,
    createdAt: Date.now(),
  };
  await saveRuntime();

  const authUrl = new URL(meta.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirect);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('resource', server.url);
  authUrl.searchParams.set('scope', (meta.scopes_supported ?? ['default']).join(' '));

  const tab = await chrome.tabs.create({ url: authUrl.toString() });
  rt.pending.tabId = tab.id;
  await saveRuntime();
}

/** Step two: the tab listener hands over the redirect URL it saw. */
export async function completeAuthorize(
  redirectUrl: string,
): Promise<
  { ok: true; serverId: string } | { ok: false; error: string; noPending?: true }
> {
  const rt = await loadRuntime();
  const pending = rt.pending;
  // `noPending` separates "this is not our callback at all" from "our callback
  // went wrong". The caller navigates the tab on the second and must not on
  // the first — it would be someone else's page.
  if (!pending) return { ok: false, error: '没有进行中的授权请求。', noPending: true };
  if (!redirectUrl.startsWith(pending.redirectUri)) {
    return { ok: false, error: '回调地址和这次授权对不上。', noPending: true };
  }

  const back = new URL(redirectUrl);
  const denied = back.searchParams.get('error');
  if (denied) {
    rt.pending = null;
    await saveRuntime();
    return {
      ok: false,
      error: `授权被拒绝：${denied} ${back.searchParams.get('error_description') ?? ''}`.trim(),
    };
  }
  if (back.searchParams.get('state') !== pending.state) {
    return { ok: false, error: '授权 state 不匹配，已中止。' };
  }
  const code = back.searchParams.get('code');
  if (!code) return { ok: false, error: '授权回调里没有 code。' };

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    client_id: pending.clientId,
    code_verifier: pending.verifier,
    resource: pending.serverUrl,
  });
  const res = await fetch(pending.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) {
    return {
      ok: false,
      error: `换取 token 失败（HTTP ${res.status}）：${(await res.text()).slice(0, 300)}`,
    };
  }

  await storeToken(pending.serverId, pending, (await res.json()) as TokenResponse);
  rt.pending = null;
  await saveRuntime();
  return { ok: true, serverId: pending.serverId };
}

async function storeToken(
  serverId: string,
  endpoints: { tokenEndpoint: string; authorizationEndpoint: string },
  token: TokenResponse,
): Promise<void> {
  const st = await serverState(serverId);
  st.accessToken = token.access_token ?? null;
  if (token.refresh_token) st.refreshToken = token.refresh_token;
  st.expiresAt = token.expires_in ? Date.now() + (token.expires_in - 60) * 1000 : null;
  // Lets `status()` tell this token apart from one left by an earlier attempt.
  st.tokenAt = Date.now();
  st.authExpiredAt = null;
  st.tokenEndpoint = endpoints.tokenEndpoint;
  st.authorizationEndpoint = endpoints.authorizationEndpoint;
  await saveRuntime();
}

/**
 * One refresh at a time per server.
 *
 * The agent runs tool calls in parallel, so N calls to the same server all
 * find the access token expired at once and would each POST the *same*
 * refresh token. OAuth 2.1 requires rotation for public clients, and a server
 * that implements the spec's recommended replay detection responds to the
 * duplicates by revoking the whole grant — signing the user out for good
 * rather than for an hour.
 */
const refreshInFlight = new Map<string, Promise<boolean>>();

export function refreshAccessToken(server: McpServer): Promise<boolean> {
  const existing = refreshInFlight.get(server.id);
  if (existing) return existing;

  const attempt = doRefreshAccessToken(server).finally(() => {
    refreshInFlight.delete(server.id);
  });
  refreshInFlight.set(server.id, attempt);
  return attempt;
}

async function doRefreshAccessToken(server: McpServer): Promise<boolean> {
  const st = await serverState(server.id);
  if (!st.refreshToken || !st.tokenEndpoint || !st.clientId) return false;

  const res = await fetch(st.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: st.refreshToken,
      client_id: st.clientId,
      resource: server.url,
    }).toString(),
  });
  if (!res.ok) {
    console.warn('[vsub/mcp] refreshing the token failed', res.status);
    return false;
  }

  const token = (await res.json()) as TokenResponse;
  if (!token.access_token) {
    // A 200 with no token in it. Keep what is stored rather than overwriting it
    // with null: `authHeader` only decided the old one had expired, and the
    // server may well still honour it. Wiping it here would leave no way back
    // except a full re-authorization.
    console.warn('[vsub/mcp] the refresh response carried no access_token');
    return false;
  }

  st.accessToken = token.access_token;
  if (token.refresh_token) st.refreshToken = token.refresh_token;
  st.expiresAt = token.expires_in ? Date.now() + (token.expires_in - 60) * 1000 : null;
  // A silent refresh clears the expiry flag too — this is the path `authHeader`
  // takes on its own, and without this the options page would keep nagging the
  // user to re-authorize something that recovered by itself.
  st.authExpiredAt = null;
  await saveRuntime();
  return true;
}

/** The Authorization header to use right now, refreshing if it has to. */
export async function authHeader(server: McpServer): Promise<string | null> {
  if (server.authMode === 'none') return null;
  if (server.authMode === 'bearer') return server.token ? `Bearer ${server.token}` : null;

  const st = await serverState(server.id);
  if (st.accessToken && (!st.expiresAt || Date.now() < st.expiresAt)) {
    return `Bearer ${st.accessToken}`;
  }
  if (await refreshAccessToken(server)) {
    const refreshed = await serverState(server.id);
    return `Bearer ${refreshed.accessToken}`;
  }
  return null;
}
