import { PAGE_MESSAGE, type PageMessage } from '@/core/messaging';

/**
 * MAIN-world hook. Registered dynamically by the background worker (see
 * `registerInjectedScript`) rather than declared in the manifest, because it
 * must run in the page's own JS realm to see the player's fetch/XHR traffic —
 * something a normal (ISOLATED) content script cannot do.
 *
 * Why intercept instead of calling the caption API ourselves: YouTube's
 * `timedtext` URLs are signed and short-lived, and the signing scheme changes.
 * Letting the player make its own request and reading the response is stable
 * across those changes. The tradeoff is that it only fires once the player has
 * actually requested captions, so `adapters/youtube.ts` keeps an active
 * fallback for the case where it never does.
 *
 * Everything here runs on every page load, so the hot path is one regex test
 * per request and nothing else.
 */
export default defineUnlistedScript(() => {
  const SUBTITLE_URL = /timedtext|\.vtt(\?|$)|\.srt(\?|$)|\.ttml(\?|$)|subtitle|caption/i;
  const YT_PLAYER_API = /\/youtubei\/v1\/(player|next)/;

  const post = (message: PageMessage) => {
    window.postMessage({ source: PAGE_MESSAGE, payload: message }, '*');
  };

  const looksLikeSubtitles = (url: string) => SUBTITLE_URL.test(url);

  const handleBody = (url: string, body: string) => {
    if (!body || body.length < 16) return;
    const u = new URL(url, location.href);
    post({
      kind: 'subtitle-payload',
      url,
      body,
      lang: u.searchParams.get('lang') ?? u.searchParams.get('tlang') ?? undefined,
      vid: u.searchParams.get('v') ?? undefined,
    });
  };

  /* --------------------------------------------------------------- fetch */

  const originalFetch = window.fetch;
  window.fetch = async function patchedFetch(input, init) {
    const response = await originalFetch.call(this, input as RequestInfo, init);
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (looksLikeSubtitles(url)) {
      // Clone before anyone reads it — a Response body can only be consumed once.
      response
        .clone()
        .text()
        .then((body) => handleBody(url, body))
        .catch(() => {});
    } else if (YT_PLAYER_API.test(url)) {
      response
        .clone()
        .json()
        .then((data) => postYoutubeMeta(data))
        .catch(() => {});
    }
    return response;
  };

  /* ----------------------------------------------------------------- XHR */

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest & { __vsubUrl?: string },
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    this.__vsubUrl = typeof url === 'string' ? url : url.href;
    if (this.__vsubUrl && looksLikeSubtitles(this.__vsubUrl)) {
      this.addEventListener('load', () => {
        // responseType 'json'/'blob' would make responseText throw; only read
        // it when the response is actually text.
        if (this.responseType === '' || this.responseType === 'text') {
          handleBody(this.__vsubUrl!, this.responseText);
        }
      });
    }
    // eslint-disable-next-line prefer-rest-params
    return originalOpen.apply(this, arguments as never);
  } as typeof XMLHttpRequest.prototype.open;

  /* ------------------------------------------------------- youtube meta */

  function postYoutubeMeta(data: unknown) {
    const vid = findString(data, 'videoId');
    if (!vid) return;
    post({ kind: 'video-meta', vid, title: findString(data, 'title') });
  }

  /** YouTube nests the fields we want at unstable depths; a bounded search is
   * more durable than a hardcoded path. */
  function findString(node: unknown, key: string, depth = 0): string | undefined {
    if (depth > 6 || node == null || typeof node !== 'object') return undefined;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === key && typeof v === 'string') return v;
      if (typeof v === 'object') {
        const found = findString(v, key, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  }
});
