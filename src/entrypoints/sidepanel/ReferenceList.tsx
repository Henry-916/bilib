import { useMemo } from 'react';
import type { MessageReference } from '@/core/references';
import { formatTimestamp, type VideoInfo } from '@/core/transcript';
import { BookIcon, PlaySmallIcon } from './icons';

export type ReferenceActionMode = 'seek' | 'open';

export interface ReferenceListProps {
  references?: MessageReference[];
  onReferenceTime?: (reference: MessageReference) => void;
  currentVideo?: VideoInfo | null;
  getActionMode?: (reference: MessageReference) => ReferenceActionMode;
  className?: string;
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
export function dedupeReferences(references: MessageReference[]): MessageReference[] {
  if (!Array.isArray(references) || references.length === 0) return [];
  const seen = new Set<string>();
  const result: MessageReference[] = [];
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
 * Determine whether a citation reference points to the currently active video.
 * Prefers exact canonical source ID (`source:video:${video.tid}:${video.vid}`).
 * Otherwise allows only normalized full URL equality (preserving query params).
 * NEVER falls back to hostname/path equality alone.
 */
export function isCurrentVideoReference(
  reference: MessageReference,
  video: VideoInfo | null,
): boolean {
  if (!video) return false;
  const canonicalSourceId = `source:video:${video.tid}:${video.vid}`;
  if (reference.sourceId === canonicalSourceId) return true;

  if (reference.url && video.url) {
    if (reference.url === video.url) return true;
    const normRef = normalizeUrlForComparison(reference.url);
    const normCur = normalizeUrlForComparison(video.url);
    if (normRef === normCur) return true;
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
}: ReferenceListProps) {
  const uniqueRefs = useMemo(
    () => (references ? dedupeReferences(references) : []),
    [references],
  );

  if (uniqueRefs.length === 0) return null;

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
          const actionMode: ReferenceActionMode | undefined =
            getActionMode
              ? getActionMode(ref)
              : currentVideo !== undefined
                ? isCurrentVideoReference(ref, currentVideo)
                  ? 'seek'
                  : 'open'
                : undefined;

          const actionLabel =
            actionMode === 'seek'
              ? `跳转到时间 ${timeRange}`
              : `打开来源，引用时间 ${timeRange}`;

          return (
            <div
              key={ref.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200/60 bg-white/70 px-2 py-1 text-xs transition-colors hover:border-neutral-300 dark:border-neutral-700/50 dark:bg-neutral-900/40 dark:hover:border-neutral-600"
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
                    onReferenceTime?.(ref);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 transition hover:bg-blue-100 hover:text-blue-900 motion-safe:active:scale-95 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/80"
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
