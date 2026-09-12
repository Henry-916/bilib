import { PAGE_MESSAGE, type PageMessage } from '@/core/messaging';
import { SUPPORTED_MATCHES } from '@/core/sites';

export const MAX_PAYLOAD_BODY_LENGTH = 1024 * 1024; // 1 MB
export const MAX_PAYLOAD_URL_LENGTH = 4096;
export const MAX_LANG_LENGTH = 64;
export const MAX_VID_LENGTH = 128;

/**
 * Validates that the message event is strictly from the same frame window and
 * origin, handling both standard web origins and sandboxed opaque ("null") origins.
 * Explicitly rejects arrays and non-objects at all boundaries.
 */
export function isValidRelayMessage(
  event: MessageEvent,
  currentWindow: Window,
): boolean {
  // 1. Same-frame only
  if (event.source !== currentWindow) return false;

  // 2. Explicit origin validation:
  const windowOrigin = currentWindow.location.origin;
  if (windowOrigin !== 'null' && event.origin !== windowOrigin) {
    return false;
  }
  // Sandboxed frames have opaque origin "null"; only "null" origin matches
  if (windowOrigin === 'null' && event.origin !== 'null') {
    return false;
  }

  // 3. Marker & payload presence (strictly non-array object)
  const data = event.data as { source?: unknown; payload?: unknown } | null;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.source !== PAGE_MESSAGE) return false;
  if (!data.payload || typeof data.payload !== 'object' || Array.isArray(data.payload)) return false;

  return true;
}

/**
 * Runtime validates schema, limits, and resolves http(s) URL.
 * Sanitizes to a fresh object with exact known subtitle payload fields,
 * stripping any foreign or caller-injected properties.
 * Explicitly rejects arrays and malformed/oversized optional lang/vid.
 */
export function sanitizeSubtitlePayload(
  rawPayload: unknown,
  baseHref = typeof window !== 'undefined' ? window.location.href : 'https://localhost/',
): PageMessage | null {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return null;
  const p = rawPayload as Record<string, unknown>;

  if (p.kind !== 'subtitle-payload') return null;
  if (
    typeof p.url !== 'string' ||
    p.url.trim() === '' ||
    p.url.length > MAX_PAYLOAD_URL_LENGTH
  ) {
    return null;
  }

  let resolvedUrl: string;
  try {
    const parsed = new URL(p.url, baseHref);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    resolvedUrl = parsed.href;
  } catch {
    return null;
  }

  if (
    typeof p.body !== 'string' ||
    p.body.length < 16 ||
    p.body.length > MAX_PAYLOAD_BODY_LENGTH
  ) {
    return null;
  }

  let lang: string | undefined;
  if (p.lang !== undefined) {
    if (typeof p.lang !== 'string' || p.lang.length > MAX_LANG_LENGTH) {
      return null; // Over-limit or wrong type must reject full payload
    }
    lang = p.lang.trim() !== '' ? p.lang.trim() : undefined;
  }

  let vid: string | undefined;
  if (p.vid !== undefined) {
    if (typeof p.vid !== 'string' || p.vid.length > MAX_VID_LENGTH) {
      return null; // Over-limit or wrong type must reject full payload
    }
    vid = p.vid.trim() !== '' ? p.vid.trim() : undefined;
  }

  // Fresh sanitized object containing strictly the known subtitle payload fields
  return {
    kind: 'subtitle-payload',
    url: resolvedUrl,
    body: p.body,
    lang,
    vid,
  };
}

export function relayMessageListener(event: MessageEvent): void {
  if (!isValidRelayMessage(event, window)) return;
  const data = event.data as { source?: string; payload?: unknown };
  const sanitized = sanitizeSubtitlePayload(data.payload, window.location.href);
  if (!sanitized) return;

  chrome.runtime
    .sendMessage({
      type: 'PAGE_EVENT',
      payload: sanitized,
    })
    .catch(() => {
      // Background may be asleep or reloaded
    });
}

export const relayContentScript = defineContentScript({
  matches: [...SUPPORTED_MATCHES],
  runAt: 'document_start',
  allFrames: true,

  main() {
    window.addEventListener('message', relayMessageListener);
  },
});

export default relayContentScript;
