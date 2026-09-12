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
  // The background worker registers this for user-added sites as well as the
  // built-in ones; patching fetch twice would report every response twice.
  //
  // A plain boolean, deliberately. This runs in the page's MAIN world, where
  // `chrome` is the page's own stub: `chrome.runtime.getManifest` does not
  // exist there, so stamping the flag with the extension version — as
  // content.ts does — throws on the very first line and the fetch patch is
  // never installed at all.
  //
  // Surviving an extension reload is fine here anyway: the hook reports
  // through `window.postMessage` under a constant marker, not through the
  // extension context, so a hook installed by a previous build still reaches
  // the relay in the new one.
  const world = window as typeof window & { __vsubHookInstalled?: boolean };
  if (world.__vsubHookInstalled) return;
  world.__vsubHookInstalled = true;

  /**
   * Two ways a URL can look like subtitles: a subtitle file extension, or a
   * path segment that says so.
   *
   * The word test is anchored to segment boundaries *in the path* on purpose.
   * It used to be a bare substring match on the whole URL, so
   * `/api/captions-settings` — or any URL with "caption" anywhere in a query
   * parameter — had its entire response body read and broadcast to the page.
   */
  const SUBTITLE_FILE = /\.(vtt|srt|ttml)(\?|$)/i;
  const SUBTITLE_PATH = /(^|[/._-])(timedtext|subtitles?|captions?)([/._-]|$)/i;

  /** Second gate: a subtitle track is text. Anything else is not ours. */
  const TEXTUAL = /^(text\/|application\/(json|xml|x-subrip|ttml))/i;


  // Same-origin only. A sandboxed frame has the opaque origin "null", which
  // postMessage rejects as a target, so those fall back to '*'. This narrows
  // who *outside* the page can read a subtitle body; scripts running in the
  // page itself can still listen, which is inherent to the postMessage bridge
  // — the real limit on exposure is how few URLs get this far.
  const target = location.origin === 'null' ? '*' : location.origin;
  const post = (message: PageMessage) => {
    window.postMessage({ source: PAGE_MESSAGE, payload: message }, target);
  };

  const looksLikeSubtitles = (url: string) => {
    let parsed: URL;
    try {
      parsed = new URL(url, location.href);
    } catch {
      return false;
    }
    return SUBTITLE_FILE.test(parsed.pathname) || SUBTITLE_PATH.test(parsed.pathname);
  };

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

    if (looksLikeSubtitles(url) && TEXTUAL.test(response.headers.get('content-type') ?? '')) {
      // Clone before anyone reads it — a Response body can only be consumed once.
      response
        .clone()
        .text()
        .then((body) => handleBody(url, body))
        .catch(() => {});
    }
    return response;
  };

  /* ----------------------------------------------------------------- XHR */

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest & { __vsubUrl?: string; __vsubHooked?: boolean },
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    this.__vsubUrl = typeof url === 'string' ? url : url.href;

    // Attach once per XHR object, not once per open(). Players reuse these,
    // and the old code stacked a listener on every call — N opens meant the
    // same response reported N times, each one carrying whichever URL was
    // opened last rather than its own.
    if (!this.__vsubHooked) {
      this.__vsubHooked = true;
      this.addEventListener('load', () => {
        // Judged at fire time against the URL this response actually came
        // from, so a reused object that has moved on to something unrelated
        // reports nothing.
        const url = this.responseURL || this.__vsubUrl;
        if (!url || !looksLikeSubtitles(url)) return;
        if (!TEXTUAL.test(this.getResponseHeader('content-type') ?? '')) return;
        // responseType 'json'/'blob' would make responseText throw; only read
        // it when the response is actually text.
        if (this.responseType === '' || this.responseType === 'text') {
          handleBody(url, this.responseText);
        }
      });
    }
    // eslint-disable-next-line prefer-rest-params
    return originalOpen.apply(this, arguments as never);
  } as typeof XMLHttpRequest.prototype.open;
});
