import { parseBilibiliJson } from '../parsers';
import type { Cue, Tid } from '@/core/transcript';

export const BILIBILI_TID: Tid = 'bilibili';

export function isBilibili(url: string): boolean {
  return /^https?:\/\/(www\.|m\.)?bilibili\.com\/video\//.test(url);
}

/** `bilibili:<aid>_<page>` — a multi-part video is several distinct transcripts. */
export function bilibiliVid(aid: number, page: number): string {
  return `${aid}_${page}`;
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

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(`bilibili ${res.status}`);
  const body = (await res.json()) as { code: number; message?: string; data: T };
  if (body.code !== 0) {
    throw new BilibiliApiError(`bilibili api ${body.code}: ${body.message ?? ''}`, body.code);
  }
  return body.data;
}

export async function fetchMeta(
  pageUrl: string,
  options?: { signal?: AbortSignal } | AbortSignal,
): Promise<BilibiliMeta | null> {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const bvid = /\/video\/(BV[\w]+)/.exec(pageUrl)?.[1];
  if (!bvid) return null;
  const page = Number(new URL(pageUrl).searchParams.get('p') ?? '1');

  const view = await getJson<{ aid: number; title: string; pages: Array<{ cid: number; part: string }> }>(
    `${API}/x/web-interface/view?bvid=${bvid}`,
    signal,
  );
  const part = view.pages[page - 1] ?? view.pages[0];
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
      signal,
    );
    subtitles = player.subtitle?.subtitles ?? [];
  } catch (error) {
    if (!(error instanceof BilibiliApiError)) throw error;

    const loggedIn = await isLoggedIn(signal);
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
  options?: { signal?: AbortSignal } | AbortSignal,
): Promise<Cue[]> {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  // subtitle_url comes back protocol-relative (`//i0.hdslb.com/...`).
  const url = sub.subtitle_url.startsWith('//') ? `https:${sub.subtitle_url}` : sub.subtitle_url;
  const res = await fetch(url, { credentials: 'omit', signal });
  if (!res.ok) throw new Error(`bilibili subtitle ${res.status}`);
  return parseBilibiliJson(await res.text());
}

async function isLoggedIn(signal?: AbortSignal): Promise<boolean> {
  try {
    const data = await getJson<{ isLogin: boolean }>(`${API}/x/web-interface/nav`, signal);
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
