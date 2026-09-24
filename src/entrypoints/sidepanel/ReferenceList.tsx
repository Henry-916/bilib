import {
  type MessageReference,
  getReferenceNavigationUrl as getCoreReferenceNavigationUrl,
} from '@/core/references';
import { formatTimestamp, type VideoInfo } from '@/core/transcript';
import { parseBilibiliPart, parseBilibiliVideoRef } from '@/capture/adapters/bilibili';

export type ReferenceActionMode = 'seek' | 'open';

export type MessageReferenceWithVideo = MessageReference;

/**
 * Recognizes a citation reference carrying Bilibili video identity.
 */
export function isBilibiliIdentityReference(
  reference: MessageReferenceWithVideo | null | undefined,
): boolean {
  return reference?.video?.tid === 'bilibili';
}

export function ExternalLinkIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

/**
 * Normalizes URL for equivalence comparison.
 * Trims hash/fragment and trailing slash on non-root paths,
 * while strictly preserving query parameters.
 */
export function normalizeUrlForComparison(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return rawUrl.trim().replace(/#.*$/, '').replace(/\/$/, '');
  }
}

/**
 * Format chunk time range safely into human-readable range string.
 * Gracefully handles missing/incomplete fromMs or toMs.
 */
export function formatReferenceRange(
  fromMs?: number | null,
  toMs?: number | null,
): string | null {
  const hasFrom = typeof fromMs === 'number' && Number.isFinite(fromMs) && fromMs >= 0;
  const hasTo = typeof toMs === 'number' && Number.isFinite(toMs) && toMs >= 0;

  if (hasFrom && hasTo) {
    return `${formatTimestamp(fromMs)} - ${formatTimestamp(toMs)}`;
  }
  if (hasFrom) {
    return formatTimestamp(fromMs);
  }
  if (hasTo) {
    return `00:00 - ${formatTimestamp(toMs)}`;
  }
  return null;
}

/**
 * Resolves a canonical timestamped navigation URL using the trusted core reference helper.
 * Returns null if the reference is non-Bilibili, timestamp is invalid/negative,
 * or video identity and URL disagree.
 */
export function buildReferenceTimestampNavigationUrl(
  reference: MessageReferenceWithVideo,
): string | null {
  if (!reference) return null;
  return getCoreReferenceNavigationUrl(reference);
}

/**
 * Resolves the navigation URL for opening an external reference.
 * Prefers the canonical timestamped navigation URL from the trusted core helper.
 * For Bilibili-identity references, if core helper returns null (validation failure),
 * returns null (fail-closed).
 * Raw reference.url fallback is permitted ONLY for legacy references without video field
 * and for non-Bilibili references.
 */
export function getReferenceNavigationUrl(
  reference: MessageReferenceWithVideo,
): string | null {
  if (!reference) return null;
  const canonicalUrl = getCoreReferenceNavigationUrl(reference);
  if (canonicalUrl) return canonicalUrl;

  // Bilibili-identity references must fail closed: no raw URL fallback
  if (isBilibiliIdentityReference(reference)) {
    return null;
  }

  // Raw URL fallback is allowed only for legacy references without video field
  // and for non-Bilibili references.
  return reference.url || null;
}

/**
 * Unified callback policy for clicking a reference time chip:
 * - For Bilibili-identity references (reference.video?.tid === 'bilibili'):
 *   Action is allowed ONLY if core getReferenceNavigationUrl returns a canonical URL.
 *   If core returns null (invalid time, malformed URL/part, or identity mismatch),
 *   it must no-op (neither inline seek nor open tab), even if video matches current video.
 *   When valid, if matching current video, inline seeks to reference.fromMs; otherwise opens the canonical URL.
 * - For non-Bilibili and legacy references:
 *   If current video matches and timestamp is valid, inline seeks; otherwise opens external URL (or raw fallback).
 */
export function handleReferenceTimeAction(
  reference: MessageReferenceWithVideo,
  options?: {
    currentVideo?: VideoInfo | null;
    onSeek?: (ms: number) => void;
  },
): void {
  if (!reference) return;

  if (isBilibiliIdentityReference(reference)) {
    // Fail-closed for Bilibili-identity: core helper must approve the canonical URL
    const canonicalUrl = getCoreReferenceNavigationUrl(reference);
    if (!canonicalUrl) {
      return; // No-op: neither seek nor tab open
    }

    if (options?.currentVideo && isCurrentVideoReference(reference, options.currentVideo)) {
      options.onSeek?.(reference.fromMs);
    } else {
      openExternalUrl(canonicalUrl);
    }
    return;
  }

  // Non-Bilibili or legacy references
  const isCurrent = options?.currentVideo
    ? isCurrentVideoReference(reference, options.currentVideo)
    : false;
  const hasValidTimestamp =
    typeof reference.fromMs === 'number' &&
    Number.isFinite(reference.fromMs) &&
    reference.fromMs >= 0;

  if (isCurrent && hasValidTimestamp) {
    options?.onSeek?.(reference.fromMs);
  } else {
    const url = getReferenceNavigationUrl(reference);
    if (url) {
      openExternalUrl(url);
    }
  }
}

/**
 * Determine whether a citation reference points to the currently active video.
 * For Bilibili-identity references (reference.video?.tid === 'bilibili'),
 * treats unparsable/malformed URL/part or core-invalid identity as false.
 * Prefers exact reference.video tid+vid when supplied.
 * Otherwise checks exact canonical sourceId (source:video:tid:vid).
 * Finally allows normalized full URL equality (preserving query params),
 * with special Bilibili P1 canonical vs default URL matching.
 * NEVER falls back to hostname/path equality alone.
 */
export function isCurrentVideoReference(
  reference: MessageReferenceWithVideo,
  video: VideoInfo | null,
): boolean {
  if (!video) return false;

  if (isBilibiliIdentityReference(reference)) {
    if (!reference.video || typeof reference.url !== 'string') {
      return false;
    }
    const urlInfo = parseBilibiliPart(reference.url);
    const vidInfo = parseBilibiliVideoRef(reference.video);
    if (!urlInfo || !vidInfo) {
      return false;
    }
    if (urlInfo.bvid !== vidInfo.bvid || urlInfo.part !== vidInfo.part) {
      return false;
    }
    if (video.tid !== 'bilibili') {
      return false;
    }
    const curVidInfo = parseBilibiliVideoRef(video);
    if (curVidInfo) {
      return vidInfo.bvid === curVidInfo.bvid && vidInfo.part === curVidInfo.part;
    }
    if (video.url) {
      const curUrlInfo = parseBilibiliPart(video.url);
      if (curUrlInfo) {
        return vidInfo.bvid === curUrlInfo.bvid && vidInfo.part === curUrlInfo.part;
      }
    }
    return reference.video.vid === video.vid;
  }

  // 1. Prefer reference.video exact tid+vid when supplied
  if (reference.video && reference.video.tid && reference.video.vid) {
    return reference.video.tid === video.tid && reference.video.vid === video.vid;
  }

  // 2. Exact canonical sourceId match
  const canonicalSourceId = `source:video:${video.tid}:${video.vid}`;
  if (reference.sourceId === canonicalSourceId) return true;

  // 3. URL-based matching fallback for historical citations
  if (reference.url && video.url) {
    if (reference.url === video.url) return true;
    const normRef = normalizeUrlForComparison(reference.url);
    const normCur = normalizeUrlForComparison(video.url);
    if (normRef === normCur) return true;

    // Bilibili P1 default vs canonical URL matching:
    // e.g. https://www.bilibili.com/video/BV1xx vs https://www.bilibili.com/video/BV1xx?p=1
    // Both represent P1. Query parameter distinctions must remain respected for other sites or non-1 parts.
    const biliRef = parseBilibiliPart(reference.url);
    const biliCur = parseBilibiliPart(video.url);
    if (biliRef && biliCur) {
      return biliRef.bvid === biliCur.bvid && biliRef.part === biliCur.part;
    }
  }

  return false;
}

/**
 * Open external URL safely in a new browser tab.
 */
export function openExternalUrl(url: string): void {
  if (!url) return;
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    void chrome.tabs.create({ url });
  } else if (typeof window !== 'undefined' && window.open) {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
