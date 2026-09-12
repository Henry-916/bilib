export const SNIFF_CACHE_KEY = 'vsub:sniff-cache:v1';
export const SNIFF_CACHE_VERSION = 1;

/** Max age before an entry is considered expired (15 minutes). */
export const MAX_ENTRY_AGE_MS = 15 * 60 * 1000;

/** Max entries per tab. */
export const MAX_ENTRIES_PER_TAB = 5;

/** Max entries across all tabs in the session cache. */
export const MAX_GLOBAL_ENTRIES = 30;

/** Max encoded UTF-8 body bytes per individual entry (1 MB). */
export const MAX_ENTRY_BODY_BYTES = 1024 * 1024;

/** Max total storage budget across all entries in the cache (5 MB). */
export const MAX_TOTAL_CACHE_BYTES = 5 * 1024 * 1024;

/** Length bounds for string fields to guard against storage bloat. */
export const MAX_ID_LENGTH = 128;
export const MAX_URL_LENGTH = 4096;
export const MAX_LANG_LENGTH = 64;
export const MAX_VID_LENGTH = 128;
export const MAX_DOC_ID_LENGTH = 128;

export interface RawSubtitlePayload {
  url: string;
  body: string;
  lang?: string;
  vid?: string;
}

export interface SenderAttribution {
  tabId: number;
  frameId: number;
  documentId?: string;
  frameUrl?: string;
  topUrl?: string;
  capturedAt?: number;
}

export interface CachedSubtitleEntry {
  id: string;
  tabId: number;
  frameId: number;
  documentId?: string;
  frameUrl: string;
  topUrl: string;
  capturedAt: number;
  url: string;
  body: string;
  lang?: string;
  vid?: string;
}

export interface SniffCacheRecord {
  version: number;
  entries: CachedSubtitleEntry[];
}

export interface RecordSniffResult {
  ok: boolean;
  ignored?: boolean;
  error?: string;
}

const textEncoder = new TextEncoder();

export function getUtf8ByteLength(str: string): number {
  return textEncoder.encode(str).length;
}

export function stripUrlFragment(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    const hashIdx = url.indexOf('#');
    return hashIdx === -1 ? url : url.slice(0, hashIdx);
  }
}

export function isValidHttpUrl(url: unknown, maxLen = MAX_URL_LENGTH): boolean {
  if (typeof url !== 'string' || url.trim() === '' || url.length > maxLen) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Directly measures the exact UTF-8 serialized JSON byte length of the record.
 */
export function measureRecordBytes(entries: CachedSubtitleEntry[]): number {
  const json = JSON.stringify({ version: SNIFF_CACHE_VERSION, entries });
  return textEncoder.encode(json).length;
}

/**
 * Validates whether a raw payload conforms to required limits and schema.
 * Rejects non-objects, arrays, non-http(s) URLs, oversized bodies, and malformed lang/vid.
 */
export function validatePayloadSchema(payload: unknown): payload is RawSubtitlePayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;

  if (!isValidHttpUrl(p.url, MAX_URL_LENGTH)) {
    return false;
  }

  if (typeof p.body !== 'string' || p.body.length < 16) return false;
  if (getUtf8ByteLength(p.body) > MAX_ENTRY_BODY_BYTES) return false;

  if (p.lang !== undefined) {
    if (typeof p.lang !== 'string' || p.lang.length > MAX_LANG_LENGTH) return false;
  }

  if (p.vid !== undefined) {
    if (typeof p.vid !== 'string' || p.vid.length > MAX_VID_LENGTH) return false;
  }

  return true;
}

/**
 * Canonical validation for persisted entries.
 * Strict check for every field, range, limits, and object shape.
 */
export function isValidCachedEntry(entry: unknown): entry is CachedSubtitleEntry {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const e = entry as Record<string, unknown>;

  // id: non-empty string <= MAX_ID_LENGTH
  if (typeof e.id !== 'string' || e.id.trim() === '' || e.id.length > MAX_ID_LENGTH) return false;

  // tabId and frameId: non-negative integers
  if (typeof e.tabId !== 'number' || !Number.isInteger(e.tabId) || e.tabId < 0) return false;
  if (typeof e.frameId !== 'number' || !Number.isInteger(e.frameId) || e.frameId < 0) return false;

  // documentId: optional string <= MAX_DOC_ID_LENGTH
  if (e.documentId !== undefined) {
    if (
      typeof e.documentId !== 'string' ||
      e.documentId.trim() === '' ||
      e.documentId.length > MAX_DOC_ID_LENGTH
    ) {
      return false;
    }
  }

  // URLs: valid http(s) and bounded
  if (!isValidHttpUrl(e.frameUrl, MAX_URL_LENGTH)) return false;
  if (!isValidHttpUrl(e.topUrl, MAX_URL_LENGTH)) return false;
  if (!isValidHttpUrl(e.url, MAX_URL_LENGTH)) return false;

  // body: string >= 16 chars and UTF-8 byte length <= MAX_ENTRY_BODY_BYTES
  if (typeof e.body !== 'string' || e.body.length < 16) return false;
  if (getUtf8ByteLength(e.body) > MAX_ENTRY_BODY_BYTES) return false;

  // lang: optional string <= MAX_LANG_LENGTH
  if (e.lang !== undefined) {
    if (typeof e.lang !== 'string' || e.lang.trim() === '' || e.lang.length > MAX_LANG_LENGTH) {
      return false;
    }
  }

  // vid: optional string <= MAX_VID_LENGTH
  if (e.vid !== undefined) {
    if (typeof e.vid !== 'string' || e.vid.trim() === '' || e.vid.length > MAX_VID_LENGTH) {
      return false;
    }
  }

  // capturedAt: finite positive number
  if (typeof e.capturedAt !== 'number' || !Number.isFinite(e.capturedAt) || e.capturedAt <= 0) {
    return false;
  }

  return true;
}

/**
 * Deterministic stable tie-breaker comparator:
 * capturedAt descending, then tabId, frameId, topUrl, frameUrl, url, body, documentId, lang, vid, id.
 * Absolutely independent of Math.random.
 */
export function compareEntriesNewestFirst(a: CachedSubtitleEntry, b: CachedSubtitleEntry): number {
  if (b.capturedAt !== a.capturedAt) return b.capturedAt - a.capturedAt;
  if (b.tabId !== a.tabId) return b.tabId - a.tabId;
  if (b.frameId !== a.frameId) return b.frameId - a.frameId;

  const topCmp = b.topUrl.localeCompare(a.topUrl);
  if (topCmp !== 0) return topCmp;

  const frameCmp = b.frameUrl.localeCompare(a.frameUrl);
  if (frameCmp !== 0) return frameCmp;

  const urlCmp = b.url.localeCompare(a.url);
  if (urlCmp !== 0) return urlCmp;

  const bodyCmp = b.body.localeCompare(a.body);
  if (bodyCmp !== 0) return bodyCmp;

  const docA = a.documentId ?? '';
  const docB = b.documentId ?? '';
  const docCmp = docB.localeCompare(docA);
  if (docCmp !== 0) return docCmp;

  const langA = a.lang ?? '';
  const langB = b.lang ?? '';
  const langCmp = langB.localeCompare(langA);
  if (langCmp !== 0) return langCmp;

  const vidA = a.vid ?? '';
  const vidB = b.vid ?? '';
  const vidCmp = vidB.localeCompare(vidA);
  if (vidCmp !== 0) return vidCmp;

  // Stable attributed/payload fields are equal: return 0 to preserve established
  // insertion order without ever using random ID as a tie-breaker.
  return 0;
}

export function compareEntriesOldestFirst(a: CachedSubtitleEntry, b: CachedSubtitleEntry): number {
  const res = compareEntriesNewestFirst(a, b);
  return res === 0 ? 0 : -res;
}

/**
 * Prunes expired and malformed entries, caps per tab and globally, and evicts
 * oldest by capturedAt (with stable deterministic tie-breaking) to strictly satisfy
 * the full serialized record byte budget.
 */
export function pruneAndEnforceBounds(
  entries: CachedSubtitleEntry[],
  now = Date.now(),
): { entries: CachedSubtitleEntry[]; modified: boolean } {
  const originalCount = entries.length;

  // 1. Filter malformed and expired
  const valid = entries.filter((entry) => {
    if (!isValidCachedEntry(entry)) return false;
    if (now - entry.capturedAt > MAX_ENTRY_AGE_MS) return false;
    // Discard far-future timestamps
    if (entry.capturedAt > now + 60_000) return false;
    return true;
  });

  // 2. Enforce per-tab cap
  const byTab = new Map<number, CachedSubtitleEntry[]>();
  for (const entry of valid) {
    const list = byTab.get(entry.tabId) ?? [];
    list.push(entry);
    byTab.set(entry.tabId, list);
  }

  const cappedPerTab: CachedSubtitleEntry[] = [];
  for (const list of byTab.values()) {
    list.sort(compareEntriesNewestFirst);
    cappedPerTab.push(...list.slice(0, MAX_ENTRIES_PER_TAB));
  }

  // 3. Enforce global count cap
  cappedPerTab.sort(compareEntriesNewestFirst);
  let globallyCapped = cappedPerTab.slice(0, MAX_GLOBAL_ENTRIES);

  // 4. Enforce total byte budget on full measured serialized record
  if (measureRecordBytes(globallyCapped) > MAX_TOTAL_CACHE_BYTES) {
    // Sort oldest first for eviction
    globallyCapped.sort(compareEntriesOldestFirst);

    while (
      globallyCapped.length > 0 &&
      measureRecordBytes(globallyCapped) > MAX_TOTAL_CACHE_BYTES
    ) {
      globallyCapped.shift();
    }

    // Re-sort newest first
    globallyCapped.sort(compareEntriesNewestFirst);
  }

  const modified =
    globallyCapped.length !== originalCount ||
    globallyCapped.some((entry, i) => entry.id !== entries[i]?.id);

  return { entries: globallyCapped, modified };
}

/* ------------------------------------------------ Module-Local Queue */

let queue: Promise<unknown> = Promise.resolve();

/**
 * Enqueues an async task sequentially. Any individual task failure rejects
 * only that operation's promise and does not poison subsequent queue tasks.
 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

/* ------------------------------------------------ Storage Helpers */

async function readRecord(): Promise<SniffCacheRecord | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) {
    return null;
  }
  const result = await chrome.storage.session.get(SNIFF_CACHE_KEY);
  const data = result?.[SNIFF_CACHE_KEY];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if ((data as SniffCacheRecord).version !== SNIFF_CACHE_VERSION) return null;
  if (!Array.isArray((data as SniffCacheRecord).entries)) return null;
  return data as SniffCacheRecord;
}

async function writeRecord(record: SniffCacheRecord): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) {
    throw new Error('chrome.storage.session is not available');
  }
  await chrome.storage.session.set({ [SNIFF_CACHE_KEY]: record });
}

/* ------------------------------------------------ Public API */

/**
 * Ingests and stores a sanitized subtitle payload attributed by background MessageSender.
 * Never throws on storage or validation failure; returns a structured result.
 */
export function recordSniffedPayload(
  payload: unknown,
  attribution: SenderAttribution,
): Promise<RecordSniffResult> {
  return enqueue(async () => {
    if (!validatePayloadSchema(payload)) {
      return { ok: false, ignored: true, error: 'invalid or oversized payload schema' };
    }

    if (
      typeof attribution.tabId !== 'number' ||
      !Number.isInteger(attribution.tabId) ||
      attribution.tabId < 0 ||
      typeof attribution.frameId !== 'number' ||
      !Number.isInteger(attribution.frameId) ||
      attribution.frameId < 0
    ) {
      return { ok: false, ignored: true, error: 'invalid sender attribution' };
    }

    const frameUrl = attribution.frameUrl || attribution.topUrl || '';
    const topUrl = attribution.topUrl || frameUrl;

    if (!isValidHttpUrl(frameUrl, MAX_URL_LENGTH) || !isValidHttpUrl(topUrl, MAX_URL_LENGTH)) {
      return { ok: false, ignored: true, error: 'invalid frame or top url' };
    }

    const capturedAt = attribution.capturedAt ?? Date.now();

    const newEntry: CachedSubtitleEntry = {
      id: `${attribution.tabId}:${attribution.frameId}:${capturedAt}:${Math.random().toString(36).slice(2, 8)}`,
      tabId: attribution.tabId,
      frameId: attribution.frameId,
      documentId: attribution.documentId,
      frameUrl,
      topUrl,
      capturedAt,
      url: payload.url,
      body: payload.body,
      lang: payload.lang?.trim() ? payload.lang.trim() : undefined,
      vid: payload.vid?.trim() ? payload.vid.trim() : undefined,
    };

    try {
      const existing = await readRecord();
      const currentEntries = existing ? existing.entries : [];
      const { entries: pruned } = pruneAndEnforceBounds([newEntry, ...currentEntries], capturedAt);

      await writeRecord({
        version: SNIFF_CACHE_VERSION,
        entries: pruned,
      });

      return { ok: true };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

/**
 * Exposes eligible candidates newest-first (at most bounded list).
 * Parser-agnostic: does not attempt parsing in cache.
 * Any lazy repair write is awaited within the same queue operation before releasing.
 */
export function getEligibleSniffedPayloads(
  tabId: number,
  pageUrl: string,
  vid?: string,
): Promise<RawSubtitlePayload[]> {
  return enqueue(async () => {
    try {
      const record = await readRecord();
      if (!record || record.entries.length === 0) return [];

      const now = Date.now();
      const { entries: valid, modified } = pruneAndEnforceBounds(record.entries, now);

      // Lazy repair: MUST await write while still inside this queue operation
      // before subsequent record/clear can begin.
      if (modified) {
        await writeRecord({ version: SNIFF_CACHE_VERSION, entries: valid }).catch((err) => {
          console.warn('[vsub] lazy repair write failed', err);
        });
      }

      const cleanTargetUrl = stripUrlFragment(pageUrl);

      // Filter eligible candidates
      const matching = valid.filter((entry) => {
        if (entry.tabId !== tabId) return false;

        // Exact top page URL match after fragment removal
        if (stripUrlFragment(entry.topUrl) !== cleanTargetUrl) return false;

        // YouTube vid mismatch guard: rule out if it positively names a different video
        if (entry.vid && vid && entry.vid !== vid) return false;

        return true;
      });

      // Candidates are already sorted newest-first by pruneAndEnforceBounds
      return matching.map((entry) => ({
        url: entry.url,
        body: entry.body,
        lang: entry.lang,
        vid: entry.vid,
      }));
    } catch (error: unknown) {
      console.warn('[vsub] sniff cache read failed, falling back', error);
      return [];
    }
  });
}

/**
 * Finds the latest eligible subtitle payload for a given tab and URL.
 * Convenience wrapper over getEligibleSniffedPayloads.
 */
export async function getLatestSniffedPayload(
  tabId: number,
  pageUrl: string,
  vid?: string,
): Promise<RawSubtitlePayload | null> {
  const candidates = await getEligibleSniffedPayloads(tabId, pageUrl, vid);
  return candidates[0] ?? null;
}

/**
 * Clears all cached subtitle payloads for a specific tab (e.g. on navigation or removal).
 */
export function clearSniffedPayloads(tabId: number): Promise<void> {
  return enqueue(async () => {
    try {
      const record = await readRecord();
      if (!record) return;

      const filtered = record.entries.filter((entry) => entry.tabId !== tabId);
      if (filtered.length === record.entries.length) return;

      await writeRecord({
        version: SNIFF_CACHE_VERSION,
        entries: filtered,
      });
    } catch {
      // Best-effort cleanup
    }
  });
}

/**
 * Clears the entire session sniff cache.
 */
export function clearAllSniffCache(): Promise<void> {
  return enqueue(async () => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.session) {
        await chrome.storage.session.remove(SNIFF_CACHE_KEY);
      }
    } catch {
      // Best-effort cleanup
    }
  });
}
