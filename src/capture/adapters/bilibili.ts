import { parseBilibiliJson } from '../parsers';
import type { Cue, Tid, VideoRef } from '@/core/transcript';
import type { Source } from '@/core/domain';
import {
  BILIBILI_API_BODY_TIMEOUT_MS,
  BILIBILI_API_HEADER_TIMEOUT_MS,
  deadline,
} from '@/core/net';

export const BILIBILI_TID: Tid = 'bilibili';

export function isBilibili(url: string): boolean {
  return /^https?:\/\/(www\.|m\.)?bilibili\.com\/video\//.test(url);
}

export function bilibiliPartVid(bvid: string, index: number = 1): string {
  return index > 1 ? `${bvid}_${index}` : bvid;
}

export function bilibiliVideoRef(bvid: string, index: number = 1): VideoRef {
  return {
    tid: BILIBILI_TID,
    vid: bilibiliPartVid(bvid, index),
  };
}

export interface VideoPart {
  video: VideoRef;
  title: string;
  url: string;
  index: number;
}

export interface BilibiliPartsInfo {
  bvid: string;
  title: string;
  parts: VideoPart[];
}

interface BiliSubtitle {
  lan: string;
  lan_doc: string;
  subtitle_url: string;
}

export interface BilibiliMeta {
  aid: number;
  cid: number;
  title: string;
  page: number;
  subtitles: BiliSubtitle[];
  /** The subtitle endpoint answers with an empty list when signed out, which is
   * indistinguishable from "no subtitles" unless we track it explicitly. */
  needLogin: boolean;
}

export interface FetchMetaOptions {
  signal?: AbortSignal;
  headerTimeoutMs?: number;
  bodyTimeoutMs?: number;
  strictPart?: boolean;
}

export class BilibiliApiTimeoutError extends Error {
  constructor(
    readonly stage: 'header' | 'body',
    message: string,
  ) {
    super(message);
    this.name = 'BilibiliApiTimeoutError';
  }
}

let defaultMetaDeadline: { headerTimeoutMs?: number; bodyTimeoutMs?: number } | null = null;

export function setBilibiliMetaDeadlineForTest(
  config: { headerTimeoutMs?: number; bodyTimeoutMs?: number } | null,
): void {
  defaultMetaDeadline = config;
}

const API = 'https://api.bilibili.com';

/**
 * All three calls must send cookies — subtitles are gated behind the user's
 * own login, and the extension deliberately has no server of its own to
 * proxy through.
 */
/** The API answered, with a refusal. Distinct from never having reached it. */
export class BilibiliApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'BilibiliApiError';
  }
}

async function readResponseText(
  res: Response,
  bodyTimeoutMs: number,
  signal?: AbortSignal,
  endpointName: string = 'api',
): Promise<string> {
  if (!res.body) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('已取消。', 'AbortError');
    return res.text();
  }

  // ONE deadline for the entire body-read operation, active across the whole reader loop
  const bodyLimit = deadline(bodyTimeoutMs, signal);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let result = '';

  let abortListener: (() => void) | null = null;
  let rejectedReason: unknown = null;

  try {
    const onAbort = () => {
      rejectedReason = bodyLimit.signal.reason;
      void reader.cancel(bodyLimit.signal.reason).catch(() => {});
    };
    abortListener = onAbort;

    if (bodyLimit.signal.aborted) {
      onAbort();
    } else {
      bodyLimit.signal.addEventListener('abort', onAbort, { once: true });
    }

    for (;;) {
      if (bodyLimit.signal.aborted) {
        if (bodyLimit.timedOut()) {
          throw new BilibiliApiTimeoutError(
            'body',
            `${endpointName} 响应体超时（${bodyTimeoutMs}ms）`,
          );
        }
        throw rejectedReason ?? bodyLimit.signal.reason ?? new DOMException('已取消。', 'AbortError');
      }

      const readRace = new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        if (bodyLimit.signal.aborted) {
          reject(bodyLimit.signal.reason);
          return;
        }

        const onAbortPending = () => {
          reject(bodyLimit.signal.reason);
        };
        bodyLimit.signal.addEventListener('abort', onAbortPending, { once: true });

        reader.read().then(
          (chunk) => {
            bodyLimit.signal.removeEventListener('abort', onAbortPending);
            resolve(chunk);
          },
          (err) => {
            bodyLimit.signal.removeEventListener('abort', onAbortPending);
            reject(err);
          },
        );
      });

      const { done, value } = await readRace;
      if (done) break;
      if (value) {
        result += decoder.decode(value, { stream: true });
      }
    }

    result += decoder.decode();
    return result;
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    if (bodyLimit.timedOut()) {
      throw new BilibiliApiTimeoutError(
        'body',
        `${endpointName} 响应体超时（${bodyTimeoutMs}ms）`,
      );
    }
    throw error;
  } finally {
    if (abortListener) {
      bodyLimit.signal.removeEventListener('abort', abortListener);
    }
    bodyLimit.dispose();
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

async function getJson<T>(
  url: string,
  options?: FetchMetaOptions | AbortSignal,
  endpointName: string = 'bilibili',
): Promise<T> {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const headerTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.headerTimeoutMs) ??
    defaultMetaDeadline?.headerTimeoutMs ??
    BILIBILI_API_HEADER_TIMEOUT_MS;
  const bodyTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.bodyTimeoutMs) ??
    defaultMetaDeadline?.bodyTimeoutMs ??
    BILIBILI_API_BODY_TIMEOUT_MS;

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  const headerLimit = deadline(headerTimeoutMs, signal);
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'include', signal: headerLimit.signal });
    headerLimit.clearTimer();
  } catch (error) {
    if (headerLimit.timedOut()) {
      throw new BilibiliApiTimeoutError(
        'header',
        `${endpointName} 响应头超时（${headerTimeoutMs}ms）`,
      );
    }
    throw error;
  } finally {
    headerLimit.dispose();
  }

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  if (!res.ok) throw new Error(`bilibili ${res.status}`);

  const text = await readResponseText(res, bodyTimeoutMs, signal, endpointName);
  const body = JSON.parse(text) as { code: number; message?: string; data: T };
  if (body.code !== 0) {
    throw new BilibiliApiError(`bilibili api ${body.code}: ${body.message ?? ''}`, body.code);
  }
  return body.data;
}

export async function fetchBilibiliPartsInfo(
  pageUrl: string,
  options?: FetchMetaOptions | AbortSignal,
): Promise<BilibiliPartsInfo | null> {
  const bvid = /\/video\/(BV[\w]+)/.exec(pageUrl)?.[1];
  if (!bvid) return null;

  const view = await getJson<{
    aid: number;
    title: string;
    pages?: Array<{ cid: number; part?: string }>;
  }>(
    `${API}/x/web-interface/view?bvid=${bvid}`,
    options,
    'view',
  );

  if (!Array.isArray(view.pages) || view.pages.length === 0) {
    return null;
  }

  const courseTitle = view.title?.trim() || bvid;
  const parts: VideoPart[] = view.pages.map((pageItem, idx) => {
    const index = idx + 1;
    const rawPart = pageItem.part?.trim();
    const partName = rawPart ? rawPart : `P${index}`;
    return {
      video: bilibiliVideoRef(bvid, index),
      title: `${courseTitle} - ${partName}`,
      url: `https://www.bilibili.com/video/${bvid}?p=${index}`,
      index,
    };
  });

  return {
    bvid,
    title: courseTitle,
    parts,
  };
}

export async function fetchMeta(
  pageUrl: string,
  options?: FetchMetaOptions | AbortSignal,
): Promise<BilibiliMeta | null> {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const bvid = /\/video\/(BV[\w]+)/.exec(pageUrl)?.[1];
  if (!bvid) return null;

  const isStrict = Boolean(options && !(options instanceof AbortSignal) && options.strictPart);
  let page: number;
  if (isStrict) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(pageUrl);
    } catch {
      return null;
    }
    const rawP = parsedUrl.searchParams.get('p');
    if (rawP === null) {
      page = 1;
    } else {
      if (!/^[1-9]\d*$/.test(rawP)) {
        return null;
      }
      page = Number.parseInt(rawP, 10);
    }
  } else {
    page = Number(new URL(pageUrl).searchParams.get('p') ?? '1');
  }

  const view = await getJson<{ aid: number; title: string; pages: Array<{ cid: number; part: string }> }>(
    `${API}/x/web-interface/view?bvid=${bvid}`,
    options,
    'view',
  );

  const part = isStrict
    ? (Number.isInteger(page) && page >= 1 && page <= view.pages.length ? view.pages[page - 1] : undefined)
    : (view.pages[page - 1] ?? view.pages[0]);
  if (!part) return null;

  // `view_points` here carries Bilibili's native chapter markers. Not read
  // yet — wire it up when the chapter UI lands rather than storing a field
  // nothing consumes.
  // Signed-out and member-gated videos make this endpoint answer with a
  // non-zero code, which `getJson` turns into a throw. Letting that escape
  // meant the blanket catch in `capture()` reported `network-error` and the
  // whole login-detection path below was unreachable on the one case it
  // exists for. Treat a failure here as "no subtitle list", then let the
  // login check say why.
  let subtitles: BiliSubtitle[] = [];
  let playerDeniedWhileSignedOut = false;
  try {
    const player = await getJson<{ subtitle?: { subtitles?: BiliSubtitle[] } }>(
      `${API}/x/player/wbi/v2?aid=${view.aid}&cid=${part.cid}`,
      options,
      'player',
    );
    subtitles = player.subtitle?.subtitles ?? [];
  } catch (error) {
    if (!(error instanceof BilibiliApiError)) throw error;

    const loggedIn = await isLoggedIn(options);
    if (loggedIn) throw error;

    playerDeniedWhileSignedOut = true;
  }
  return {
    aid: view.aid,
    cid: part.cid,
    title: view.pages.length > 1 ? `${view.title} - ${part.part}` : view.title,
    page,
    subtitles,
    needLogin: playerDeniedWhileSignedOut,
  };
}

export async function fetchSubtitle(
  sub: BiliSubtitle,
  options?: FetchMetaOptions | AbortSignal,
): Promise<Cue[]> {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const headerTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.headerTimeoutMs) ??
    defaultMetaDeadline?.headerTimeoutMs ??
    BILIBILI_API_HEADER_TIMEOUT_MS;
  const bodyTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.bodyTimeoutMs) ??
    defaultMetaDeadline?.bodyTimeoutMs ??
    BILIBILI_API_BODY_TIMEOUT_MS;

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  // subtitle_url comes back protocol-relative (`//i0.hdslb.com/...`).
  const url = sub.subtitle_url.startsWith('//') ? `https:${sub.subtitle_url}` : sub.subtitle_url;
  const headerLimit = deadline(headerTimeoutMs, signal);
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'omit', signal: headerLimit.signal });
    headerLimit.clearTimer();
  } catch (error) {
    if (headerLimit.timedOut()) {
      throw new BilibiliApiTimeoutError(
        'header',
        `subtitle 响应头超时（${headerTimeoutMs}ms）`,
      );
    }
    throw error;
  } finally {
    headerLimit.dispose();
  }

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  if (!res.ok) throw new Error(`bilibili subtitle ${res.status}`);

  const text = await readResponseText(res, bodyTimeoutMs, signal, 'subtitle');
  return parseBilibiliJson(text);
}

async function isLoggedIn(options?: FetchMetaOptions | AbortSignal): Promise<boolean> {
  try {
    const data = await getJson<{ isLogin: boolean }>(`${API}/x/web-interface/nav`, options, 'nav');
    return Boolean(data?.isLogin);
  } catch (error) {
    // This is Bilibili's documented signed-out response from nav. Any other
    // business failure remains ambiguous and must stay visible to the caller.
    if (error instanceof BilibiliApiError && error.code === -101) return false;
    throw error;
  }
}

export function pickSubtitle(subs: BiliSubtitle[], preferLang: string): BiliSubtitle | null {
  if (subs.length === 0) return null;
  const base = preferLang.split('-')[0]!;
  return subs.find((s) => s.lan.startsWith(base)) ?? subs[0]!;
}

export function parseBilibiliPart(url: string): { bvid: string; part: number } | null {
  const bvid = /\/video\/(BV[\w]+)/.exec(url)?.[1];
  if (!bvid) return null;
  try {
    const parsed = new URL(url);
    const pParam = parsed.searchParams.get('p');
    if (pParam === null) {
      return { bvid, part: 1 };
    }
    if (!/^[1-9]\d*$/.test(pParam)) {
      return null;
    }
    const part = Number.parseInt(pParam, 10);
    return { bvid, part };
  } catch {
    return null;
  }
}

export function parseBilibiliVideoRef(video: VideoRef): { bvid: string; part: number } | null {
  if (video.tid !== BILIBILI_TID) return null;
  const multiPartMatch = /^(BV[\w]+)_([1-9]\d*)$/.exec(video.vid);
  if (multiPartMatch && multiPartMatch[1] && multiPartMatch[2]) {
    return {
      bvid: multiPartMatch[1],
      part: Number.parseInt(multiPartMatch[2], 10),
    };
  }
  const singlePartMatch = /^(BV[\w]+)$/.exec(video.vid);
  if (singlePartMatch && singlePartMatch[1]) {
    return {
      bvid: singlePartMatch[1],
      part: 1,
    };
  }
  return null;
}

export function isConsistentBilibiliSource(
  source: Source,
): { ok: true; bvid: string; part: number; video: VideoRef } | { ok: false; reason: 'unsupported' | 'identity-mismatch'; error: string } {
  if (source.type !== 'video' || !source.video || source.video.tid !== BILIBILI_TID) {
    return { ok: false, reason: 'unsupported', error: 'Source is not a Bilibili video' };
  }
  if (!isBilibili(source.url)) {
    return { ok: false, reason: 'unsupported', error: 'Source URL is not a valid Bilibili URL' };
  }
  const urlPart = parseBilibiliPart(source.url);
  if (!urlPart) {
    return { ok: false, reason: 'identity-mismatch', error: 'Invalid Bilibili URL or part parameter' };
  }
  const refPart = parseBilibiliVideoRef(source.video);
  if (!refPart) {
    return { ok: false, reason: 'identity-mismatch', error: 'Invalid Bilibili video reference vid' };
  }
  if (urlPart.bvid !== refPart.bvid || urlPart.part !== refPart.part) {
    return { ok: false, reason: 'identity-mismatch', error: 'Bilibili video reference part does not match URL part' };
  }
  const expectedVid = bilibiliPartVid(urlPart.bvid, urlPart.part);
  if (source.video.vid !== expectedVid) {
    return { ok: false, reason: 'identity-mismatch', error: 'Source video vid does not match canonical part vid' };
  }
  const expectedCanonicalKey = `video:${BILIBILI_TID}:${expectedVid}`;
  if (source.canonicalKey !== expectedCanonicalKey) {
    return { ok: false, reason: 'identity-mismatch', error: 'Source canonical key mismatch' };
  }
  return {
    ok: true,
    bvid: urlPart.bvid,
    part: urlPart.part,
    video: { tid: BILIBILI_TID, vid: expectedVid },
  };
}
