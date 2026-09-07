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
  chapters: Array<{ ms: number; title: string }>;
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
async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`bilibili ${res.status}`);
  const body = (await res.json()) as { code: number; message?: string; data: T };
  if (body.code !== 0) throw new Error(`bilibili api ${body.code}: ${body.message ?? ''}`);
  return body.data;
}

export async function fetchMeta(pageUrl: string): Promise<BilibiliMeta | null> {
  const bvid = /\/video\/(BV[\w]+)/.exec(pageUrl)?.[1];
  if (!bvid) return null;
  const page = Number(new URL(pageUrl).searchParams.get('p') ?? '1');

  const view = await getJson<{ aid: number; title: string; pages: Array<{ cid: number; part: string }> }>(
    `${API}/x/web-interface/view?bvid=${bvid}`,
  );
  const part = view.pages[page - 1] ?? view.pages[0];
  if (!part) return null;

  const player = await getJson<{
    subtitle?: { subtitles?: BiliSubtitle[] };
    view_points?: Array<{ from: number; content: string }>;
  }>(`${API}/x/player/wbi/v2?aid=${view.aid}&cid=${part.cid}`);

  const subtitles = player.subtitle?.subtitles ?? [];
  return {
    aid: view.aid,
    cid: part.cid,
    title: view.pages.length > 1 ? `${view.title} - ${part.part}` : view.title,
    page,
    subtitles,
    chapters: (player.view_points ?? []).map((v) => ({
      ms: Math.round(v.from * 1000),
      title: v.content,
    })),
    needLogin: subtitles.length === 0 && !(await isLoggedIn()),
  };
}

export async function fetchSubtitle(sub: BiliSubtitle): Promise<Cue[]> {
  // subtitle_url comes back protocol-relative (`//i0.hdslb.com/...`).
  const url = sub.subtitle_url.startsWith('//') ? `https:${sub.subtitle_url}` : sub.subtitle_url;
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`bilibili subtitle ${res.status}`);
  return parseBilibiliJson(await res.text());
}

async function isLoggedIn(): Promise<boolean> {
  try {
    const data = await getJson<{ isLogin: boolean }>(`${API}/x/web-interface/nav`);
    return data.isLogin;
  } catch {
    // `nav` returns code -101 when signed out, which getJson turns into a throw.
    return false;
  }
}

export function pickSubtitle(subs: BiliSubtitle[], preferLang: string): BiliSubtitle | null {
  if (subs.length === 0) return null;
  const base = preferLang.split('-')[0]!;
  return subs.find((s) => s.lan.startsWith(base)) ?? subs[0]!;
}
