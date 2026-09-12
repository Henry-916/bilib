/**
 * Where the extension is allowed to inject anything.
 *
 * Both of our scripts used to run on every http(s) page: the ISOLATED content
 * script and — worse — the MAIN-world hook, which patches `fetch` and
 * `XMLHttpRequest` in the page's own realm. That is far more reach than the
 * feature needs, so injection is now limited to the sites with a real adapter
 * plus whatever the user explicitly adds.
 *
 * The cost is that the two generic fallbacks (the page's own `<track>` cues,
 * and sniffing subtitle-shaped network traffic) no longer work on an arbitrary
 * site until it is added under Settings. That is the intended trade.
 */

/** Sites with a dedicated adapter — always injected. */
export const SUPPORTED_MATCHES = [
  'https://*.youtube.com/*',
  'https://*.youtube-nocookie.com/*',
  'https://*.bilibili.com/*',
] as const;

/**
 * Turns what the user typed into a match pattern.
 *
 * Accepts a bare host (`example.com`), a host with a scheme, or a full URL,
 * and always widens to "this host, its subdomains, every path" — per-path
 * permissions would be a promise we cannot keep, since a SPA navigates
 * without reloading.
 */
export function siteToMatchPattern(input: string): string | null {
  const raw = input.trim();
  if (raw === '') return null;

  let host: string;
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname;
  } catch {
    return null;
  }
  if (host === '' || !host.includes('.')) return null;

  // Chrome's match-pattern parser is stricter than the URL parser: an
  // underscore, a trailing dot or a leftover wildcard makes it reject the
  // whole `registerContentScripts` batch. Screen those out here rather than
  // finding out at registration time, when the failure is anonymous.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)) {
    return null;
  }

  // A leading "www." is noise: `*.` already covers it.
  const bare = host.replace(/^www\./, '');
  return `https://*.${bare}/*`;
}

const PATTERN_PREFIX = 'https://*.';
const PATTERN_SUFFIX = '/*';

/**
 * Checks whether a broader match pattern covers a narrower match pattern.
 *
 * Supports the format used by this project: `https://*.host/*`.
 * Under Chrome match-pattern semantics, `*.domain.com` matches `domain.com`
 * and all of its subdomains (e.g. `m.domain.com`).
 */
export function matchPatternCovers(broader: string, narrower: string): boolean {
  if (!broader.startsWith(PATTERN_PREFIX) || !broader.endsWith(PATTERN_SUFFIX)) return false;
  if (!narrower.startsWith(PATTERN_PREFIX) || !narrower.endsWith(PATTERN_SUFFIX)) return false;

  const broaderHost = broader.slice(PATTERN_PREFIX.length, -PATTERN_SUFFIX.length).toLowerCase();
  const narrowerHost = narrower.slice(PATTERN_PREFIX.length, -PATTERN_SUFFIX.length).toLowerCase();

  if (!broaderHost || !narrowerHost) return false;
  return narrowerHost === broaderHost || narrowerHost.endsWith(`.${broaderHost}`);
}

/**
 * Returns match patterns for extra sites that must be registered dynamically.
 *
 * Patterns already covered by SUPPORTED_MATCHES (e.g. `youtube.com`,
 * `www.youtube.com`, or subdomains like `m.youtube.com`) are excluded so the
 * static content script is not registered twice on the same host.
 */
export function dynamicExtraMatches(extraSites: string[]): string[] {
  const extras = new Set<string>();
  for (const site of extraSites) {
    const pattern = siteToMatchPattern(site);
    if (!pattern) continue;
    const isCovered = SUPPORTED_MATCHES.some((supported) => matchPatternCovers(supported, pattern));
    if (!isCovered) {
      extras.add(pattern);
    }
  }
  return [...extras];
}

/** Every pattern to register, deduplicated. */
export function injectionMatches(extraSites: string[]): string[] {
  const patterns = new Set<string>(SUPPORTED_MATCHES);
  for (const site of extraSites) {
    const pattern = siteToMatchPattern(site);
    if (pattern) patterns.add(pattern);
  }
  return [...patterns];
}
