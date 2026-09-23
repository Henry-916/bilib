import React from 'react';
import type { MessageReference } from '@/core/references';
import { formatTimestamp } from '@/core/transcript';
import {
  getReferenceNavigationUrl,
  openExternalUrl,
} from '@/entrypoints/sidepanel/ReferenceList';

export interface CitationPillProps {
  reference: MessageReference;
  shortLabel?: string;
  onClick?: () => void;
  className?: string;
  'data-testid'?: string;
  skin?: 'default' | 'exlibris';
}

/**
 * Extracts a concise identifiable prefix from a source title.
 * Examples:
 * - "P3 · 动态规划" -> "P3"
 * - "P3: Architecture" -> "P3"
 * - "P3 - 快速入门" -> "P3"
 * - "[P3] 基础" -> "P3"
 * - "React 核心教程 · 第一讲" -> "React 核心教程"
 * - "深入理解 - P1" -> "深入理解"
 */
export function extractCandidatePrefix(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return '';

  // 1. Bracketed prefix at start: e.g. "[P3] 标题", "【P3】标题", "(P3) 标题"
  const bracketMatch = /^[\[【(]([^\]】)]+)[\]】)]\s*/.exec(trimmed);
  if (bracketMatch && bracketMatch[1]?.trim()) {
    return bracketMatch[1].trim();
  }

  // 2. Part prefix at start: e.g. "P3", "P3: xxx", "P3 - xxx", "P3 xxx", "EP2", "Part 1"
  const partMatch = /^(P\d+|EP\d+|Part\s*\d+|Vol\s*\d+)\b/i.exec(trimmed);
  if (partMatch && partMatch[1]) {
    return partMatch[1].trim();
  }

  // 3. Delimiter split: e.g. "React · 基础", "Vue - 进阶", "Course: Intro", "Chapter | One"
  const delimiterMatch = /\s*(?:\s-\s|[·|—–:]|：)\s*/.exec(trimmed);
  if (delimiterMatch && delimiterMatch.index > 0) {
    const prefix = trimmed.slice(0, delimiterMatch.index).trim();
    if (prefix) return prefix;
  }

  return trimmed;
}

/**
 * Pure function that maps each reference ID to a short source label.
 *
 * Derives a recognizable short prefix from `reference.title` (e.g. `P3`).
 * When multiple distinct references in the same set share the same short name,
 * it falls back to a longer recognizable snippet to resolve the conflict.
 */
export function shortSourceLabel(
  refs: readonly MessageReference[] | MessageReference[],
): Map<string, string> {
  const result = new Map<string, string>();
  if (!Array.isArray(refs) || refs.length === 0) {
    return result;
  }

  // 1. Group refs by their candidate short label
  const candidateGroups = new Map<string, MessageReference[]>();

  for (const ref of refs) {
    if (!ref) continue;
    const title = (ref.title || '').trim();
    const candidate = extractCandidatePrefix(title) || title || '来源';

    const group = candidateGroups.get(candidate);
    if (group) {
      group.push(ref);
    } else {
      candidateGroups.set(candidate, [ref]);
    }
  }

  // 2. Resolve conflicts
  for (const [candidate, group] of candidateGroups) {
    // Check if the group contains references with distinct source titles
    const distinctTitles = new Set(group.map((r) => (r.title || '').trim()));

    if (distinctTitles.size <= 1) {
      // All refs in this group point to the same source: use candidate prefix
      for (const ref of group) {
        assignLabel(result, ref, candidate);
      }
    } else {
      // Conflict: multiple distinct sources share the same candidate prefix.
      // Fall back to longer recognizable snippet (e.g. full title).
      for (const ref of group) {
        const fullTitle = (ref.title || '').trim();
        const longerLabel = fullTitle || candidate;
        assignLabel(result, ref, longerLabel);
      }
    }
  }

  return result;
}

function assignLabel(map: Map<string, string>, ref: MessageReference, label: string) {
  if (ref.id) map.set(ref.id, label);
  if (ref.chunkId) {
    map.set(ref.chunkId, label);
    map.set(`knowledge:${ref.chunkId}`, label);
  }
}

/**
 * Formats a timestamp range into human-readable string.
 */
function formatTimeRange(fromMs?: number | null, toMs?: number | null): string | null {
  const hasFrom = typeof fromMs === 'number' && Number.isFinite(fromMs) && fromMs >= 0;
  const hasTo = typeof toMs === 'number' && Number.isFinite(toMs) && toMs >= 0;

  if (hasFrom && hasTo) {
    if (fromMs === toMs) return formatTimestamp(fromMs);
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
 * Inline citation badge component.
 *
 * Formats: `{短来源名} · {mm:ss}`
 * Styling: a translucent accent capsule that sits on the text baseline, sized
 * to ride inside a 13.5px line without stretching it.
 * Tooltip: full title + time range
 * Action: clicking invokes onClick or navigates to canonical reference URL via getReferenceNavigationUrl
 */
export function CitationPill({
  reference,
  shortLabel,
  onClick,
  className = '',
  'data-testid': dataTestId = 'citation-pill',
  skin = 'default',
}: CitationPillProps) {
  const labelPrefix =
    shortLabel || extractCandidatePrefix(reference.title || '') || reference.title || '来源';

  const hasValidTimestamp =
    typeof reference.fromMs === 'number' &&
    Number.isFinite(reference.fromMs) &&
    reference.fromMs >= 0;
  const stamp = hasValidTimestamp ? formatTimestamp(reference.fromMs!) : null;
  const displayText = stamp ? `${labelPrefix} · ${stamp}` : labelPrefix;

  const timeRange = formatTimeRange(reference.fromMs, reference.toMs);
  const tooltip = timeRange ? `${reference.title} · ${timeRange}` : reference.title;

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (onClick) {
      onClick();
      return;
    }
    const url = getReferenceNavigationUrl(reference);
    if (url) {
      openExternalUrl(url);
    }
  };

  const defaultClasses =
    'mx-0.5 inline-flex cursor-pointer items-center whitespace-nowrap rounded-full border border-accent-soft bg-accent-soft px-1.5 py-[1px] align-[1px] text-[10.5px] font-medium leading-[1.4] tabular-nums text-accent-text transition-colors hover:bg-accent-soft-hover';
  const exlibrisClasses =
    'mx-0.5 inline-flex h-[22px] cursor-pointer items-center whitespace-nowrap rounded-[3px] border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft px-2 align-[1px] font-mono text-[10.5px] leading-none tabular-nums text-accent-text transition-colors hover:bg-accent-soft-hover';

  return (
    <button
      type="button"
      onClick={handleClick}
      title={tooltip}
      aria-label={tooltip}
      data-testid={dataTestId}
      className={`${skin === 'exlibris' ? exlibrisClasses : defaultClasses} ${className}`}
    >
      {displayText}
    </button>
  );
}
