import type { VideoRef } from './transcript';

/**
 * Unified message reference contract following the documented architecture
 * (docs/architecture.md §4.8). This is a pure, dependency-free data model:
 * it must never import from repositories or messaging, and producers must
 * populate it only from records that passed their own scope/integrity
 * validation — never from model or caller input.
 */
export interface MessageReference {
  /** Stable citation id; for knowledge chunks this is `knowledge:${chunk.id}`. */
  id: string;
  /** Source kind the citation points at; knowledge citations come from video Sources. */
  kind: 'video';
  /** Id of the verified persisted Source backing this citation. */
  sourceId: string;
  /** Verified video identity from the persisted Source backing this citation. */
  video?: VideoRef;
  /** Id of the verified Knowledge document backing this citation. */
  documentId?: string;
  /** Id of the verified Knowledge chunk backing this citation. */
  chunkId?: string;
  /**
   * Present only when the effective search scope attributes the Source to
   * exactly one project; omitted entirely for shared or ambiguous scope.
   */
  projectId?: string;
  /** Trusted persisted Source title, never chunk or caller metadata. */
  title: string;
  /** Trusted persisted Source url, never chunk or caller metadata. */
  url: string;
  /** Verified chunk time range start in milliseconds. */
  fromMs: number;
  /** Verified chunk time range end in milliseconds. */
  toMs: number;
}

function parseBilibiliUrl(rawUrl: string): { bvid: string; part: number } | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'bilibili.com' && host !== 'www.bilibili.com' && host !== 'm.bilibili.com') {
      return null;
    }
    const match = /^\/video\/(BV[0-9a-zA-Z]+)/.exec(parsed.pathname);
    if (!match || !match[1]) return null;
    const bvid = match[1];

    const pParam = parsed.searchParams.get('p');
    let part = 1;
    if (pParam !== null) {
      if (!/^[1-9]\d*$/.test(pParam)) return null;
      part = Number.parseInt(pParam, 10);
    }
    return { bvid, part };
  } catch {
    return null;
  }
}

function parseBilibiliVideoRef(video: VideoRef): { bvid: string; part: number } | null {
  if (video.tid !== 'bilibili' || typeof video.vid !== 'string') return null;
  const vid = video.vid.trim();
  const multiMatch = /^(BV[0-9a-zA-Z]+)_([1-9]\d*)$/.exec(vid);
  if (multiMatch && multiMatch[1] && multiMatch[2]) {
    return {
      bvid: multiMatch[1],
      part: Number.parseInt(multiMatch[2], 10),
    };
  }
  const singleMatch = /^(BV[0-9a-zA-Z]+)$/.exec(vid);
  if (singleMatch && singleMatch[1]) {
    return {
      bvid: singleMatch[1],
      part: 1,
    };
  }
  return null;
}

function parseLegacyBilibiliSourceId(sourceId: string): { bvid: string; part: number } | null {
  if (typeof sourceId !== 'string') return null;
  const match = /^source:video:bilibili:(BV[0-9a-zA-Z]+)(?:_([1-9]\d*))?$/.exec(sourceId.trim());
  if (!match || !match[1]) return null;
  return {
    bvid: match[1],
    part: match[2] ? Number.parseInt(match[2], 10) : 1,
  };
}

/**
 * Returns a canonical Bilibili timestamp navigation URL for a trusted MessageReference:
 * `https://www.bilibili.com/video/<base-BVID>?p=<part>&t=<whole-seconds>`
 * where P1 is explicit `p=1`.
 *
 * Returns null if:
 * - reference is non-video or non-Bilibili
 * - fromMs is non-finite or negative
 * - video identity and source URL disagree on BVID or part index
 * - source URL is malformed or invalid
 */
export function getReferenceNavigationUrl(reference: MessageReference): string | null {
  if (!reference || reference.kind !== 'video') return null;
  if (typeof reference.fromMs !== 'number' || !Number.isFinite(reference.fromMs) || reference.fromMs < 0) {
    return null;
  }
  if (typeof reference.url !== 'string') return null;

  const urlInfo = parseBilibiliUrl(reference.url);
  if (!urlInfo) return null;

  let identityInfo: { bvid: string; part: number } | null = null;
  if (reference.video) {
    identityInfo = parseBilibiliVideoRef(reference.video);
    if (!identityInfo) return null;
  } else if (reference.sourceId) {
    identityInfo = parseLegacyBilibiliSourceId(reference.sourceId);
    if (!identityInfo) return null;
  } else {
    return null;
  }

  // Must match on BVID and part index
  if (identityInfo.bvid !== urlInfo.bvid || identityInfo.part !== urlInfo.part) {
    return null;
  }

  const wholeSeconds = Math.floor(reference.fromMs / 1000);
  return `https://www.bilibili.com/video/${identityInfo.bvid}?p=${identityInfo.part}&t=${wholeSeconds}`;
}

export const getBilibiliReferenceNavigationUrl = getReferenceNavigationUrl;
