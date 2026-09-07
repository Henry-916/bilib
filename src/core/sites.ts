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

  // A leading "www." is noise: `*.` already covers it.
  const bare = host.replace(/^www\./, '');
  return `https://*.${bare}/*`;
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
