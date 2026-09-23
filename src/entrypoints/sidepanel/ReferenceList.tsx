import { useMemo } from 'react';
import {
  type MessageReference,
  getReferenceNavigationUrl as getCoreReferenceNavigationUrl,
} from '@/core/references';
import { formatTimestamp, type VideoInfo } from '@/core/transcript';
import { parseBilibiliPart, parseBilibiliVideoRef } from '@/capture/adapters/bilibili';
import { BookIcon, PlaySmallIcon } from './icons';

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

export interface ReferenceListProps {
  references?: MessageReferenceWithVideo[];
  onReferenceTime?: (reference: MessageReferenceWithVideo) => void;
  currentVideo?: VideoInfo | null;
  getActionMode?: (reference: MessageReferenceWithVideo) => ReferenceActionMode;
  className?: string;
  skin?: 'default' | 'exlibris';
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
 * Defensively deduplicate references by stable citation `id`.
 */
export function dedupeReferences(references: MessageReferenceWithVideo[]): MessageReferenceWithVideo[] {
  if (!Array.isArray(references) || references.length === 0) return [];
  const seen = new Set<string>();
  const result: MessageReferenceWithVideo[] = [];
  for (const ref of references) {
    if (!ref) continue;
    const key = ref.id || `${ref.sourceId ?? ''}:${ref.fromMs ?? ''}:${ref.toMs ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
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

export function ReferenceList({
  references,
  onReferenceTime,
  currentVideo,
  getActionMode,
  className = '',
  skin = 'default',
}: ReferenceListProps) {
  const uniqueRefs = useMemo(
    () => (references ? dedupeReferences(references) : []),
    [references],
  );

  if (uniqueRefs.length === 0) return null;

  const effectiveOnReferenceTime =
    onReferenceTime ??
    ((ref: MessageReferenceWithVideo) => {
      handleReferenceTimeAction(ref, { currentVideo });
    });

  return (
    <div
      className={`mt-2.5 border-t border-neutral-200/60 pt-2 text-xs dark:border-neutral-700/60 ${className}`}
      data-testid="reference-section"
    >
      <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
        <BookIcon className="h-3 w-3 text-neutral-400 dark:text-neutral-500" />
        <span>来源</span>
      </div>
      <div className="space-y-1.5">
        {uniqueRefs.map((ref) => {
          const timeRange = formatReferenceRange(ref.fromMs, ref.toMs);
          const isBili = isBilibiliIdentityReference(ref);
          const hasValidTimestamp =
            typeof ref.fromMs === 'number' &&
            Number.isFinite(ref.fromMs) &&
            ref.fromMs >= 0;
          const isBiliApproved = isBili ? getCoreReferenceNavigationUrl(ref) !== null : true;
          const isCurrent =
            currentVideo && hasValidTimestamp && isBiliApproved
              ? isCurrentVideoReference(ref, currentVideo)
              : false;
          const actionMode: ReferenceActionMode =
            getActionMode
              ? getActionMode(ref)
              : isCurrent
                ? 'seek'
                : 'open';

          const actionLabel =
            actionMode === 'seek'
              ? `跳转到时间 ${timeRange}`
              : `打开来源，引用时间 ${timeRange}`;

          return (
            <div
              key={ref.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200/60 bg-white/70 px-2 py-1 text-xs transition-colors hover:border-neutral-300 dark:border-neutral-700/50 dark:bg-neutral-900/40 dark:hover:border-neutral-600"
              style={isCurrent ? { boxShadow: 'inset 2px 0 0 0 var(--vsub-cue-bar)' } : undefined}
              data-testid="reference-item"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {ref.url ? (
                  <a
                    href={ref.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      openExternalUrl(ref.url!);
                    }}
                    className="group inline-flex min-w-0 flex-1 items-center gap-1 text-xs text-neutral-700 hover:text-blue-600 dark:text-neutral-300 dark:hover:text-blue-400"
                    title={ref.title || ref.url}
                    aria-label={ref.title || ref.url}
                    data-testid="reference-title-link"
                  >
                    <span className="truncate font-medium underline-offset-2 group-hover:underline">
                      {ref.title || ref.url}
                    </span>
                    <ExternalLinkIcon className="h-3 w-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
                  </a>
                ) : (
                  <span
                    className="truncate font-medium text-neutral-700 dark:text-neutral-300"
                    title={ref.title}
                    data-testid="reference-title-text"
                  >
                    {ref.title || '未知来源'}
                  </span>
                )}
              </div>

              {timeRange ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    effectiveOnReferenceTime(ref);
                  }}
                  className={
                    skin === 'exlibris'
                      ? 'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[3px] border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft px-2 font-mono text-[10.5px] font-medium leading-none text-accent-text transition hover:bg-accent-soft-hover motion-safe:active:scale-95'
                      : 'inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 transition hover:bg-blue-100 hover:text-blue-900 motion-safe:active:scale-95 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/80'
                  }
                  title={actionLabel}
                  aria-label={actionLabel}
                  data-testid="reference-time-chip"
                >
                  <PlaySmallIcon className="h-2 w-2 shrink-0 fill-current opacity-80" />
                  <span>{timeRange}</span>
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
