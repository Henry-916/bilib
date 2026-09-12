import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllSniffCache,
  clearSniffedPayloads,
  compareEntriesNewestFirst,
  compareEntriesOldestFirst,
  getEligibleSniffedPayloads,
  getLatestSniffedPayload,
  getUtf8ByteLength,
  isValidCachedEntry,
  MAX_ENTRIES_PER_TAB,
  MAX_ENTRY_AGE_MS,
  MAX_ENTRY_BODY_BYTES,
  MAX_GLOBAL_ENTRIES,
  MAX_TOTAL_CACHE_BYTES,
  measureRecordBytes,
  pruneAndEnforceBounds,
  recordSniffedPayload,
  SNIFF_CACHE_KEY,
  SNIFF_CACHE_VERSION,
  stripUrlFragment,
  type CachedSubtitleEntry,
  type SniffCacheRecord,
} from './sniff-cache';

function createMockSessionStorage() {
  let store: Record<string, unknown> = {};
  return {
    get: vi.fn((key: string) => Promise.resolve({ [key]: store[key] })),
    set: vi.fn((items: Record<string, unknown>) => {
      Object.assign(store, items);
      return Promise.resolve();
    }),
    remove: vi.fn((key: string) => {
      delete store[key];
      return Promise.resolve();
    }),
    get raw() {
      return store;
    },
    setRaw: (newStore: Record<string, unknown>) => {
      store = { ...newStore };
    },
  };
}

describe('Sniff Cache', () => {
  let mockStorage: ReturnType<typeof createMockSessionStorage>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockStorage = createMockSessionStorage();
    vi.stubGlobal('chrome', {
      storage: {
        session: mockStorage,
      },
    });
  });

  it('records valid payload with sender attribution and retrieves it', async () => {
    const now = Date.now();
    const payload = {
      url: 'https://example.com/subs.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello world',
      lang: 'en',
    };
    const attribution = {
      tabId: 1,
      frameId: 0,
      frameUrl: 'https://example.com/watch',
      topUrl: 'https://example.com/watch',
      capturedAt: now,
    };

    const res = await recordSniffedPayload(payload, attribution);
    expect(res).toEqual({ ok: true });

    const retrieved = await getLatestSniffedPayload(1, 'https://example.com/watch');
    expect(retrieved).toEqual({
      url: 'https://example.com/subs.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello world',
      lang: 'en',
      vid: undefined,
    });
  });

  it('persists in chrome.storage.session across vi.resetModules', async () => {
    const now = Date.now();
    const payload = {
      url: 'https://example.com/subtitles.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:02.000\nPersistent subtitle text',
    };
    const attribution = {
      tabId: 2,
      frameId: 0,
      topUrl: 'https://example.com/page',
      capturedAt: now,
    };

    await recordSniffedPayload(payload, attribution);

    // Verify written to storage
    expect(mockStorage.set).toHaveBeenCalledWith(
      expect.objectContaining({
        [SNIFF_CACHE_KEY]: expect.objectContaining({
          version: SNIFF_CACHE_VERSION,
        }),
      }),
    );

    // Reset module cache and re-import
    vi.resetModules();
    const reloaded = await import('./sniff-cache');
    const retrieved = await reloaded.getLatestSniffedPayload(2, 'https://example.com/page');
    expect(retrieved).toEqual({
      url: 'https://example.com/subtitles.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:02.000\nPersistent subtitle text',
      lang: undefined,
      vid: undefined,
    });
  });

  it('expires entries older than TTL (15 minutes)', async () => {
    const now = 1_000_000;
    const oldEntry: CachedSubtitleEntry = {
      id: 'old',
      tabId: 1,
      frameId: 0,
      frameUrl: 'https://example.com',
      topUrl: 'https://example.com',
      capturedAt: now - (MAX_ENTRY_AGE_MS + 1000), // expired
      url: 'https://example.com/sub.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nOld subtitle',
    };
    const freshEntry: CachedSubtitleEntry = {
      id: 'fresh',
      tabId: 1,
      frameId: 0,
      frameUrl: 'https://example.com',
      topUrl: 'https://example.com',
      capturedAt: now - 5000, // fresh
      url: 'https://example.com/sub2.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nFresh subtitle',
    };

    const { entries, modified } = pruneAndEnforceBounds([oldEntry, freshEntry], now);
    expect(modified).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe('fresh');
  });

  it('drops malformed or corrupted entries safely during prune', async () => {
    const malformedEntries = [
      null,
      undefined,
      { id: 'missing-fields' },
      { id: 'bad-tab', tabId: 'not-a-number', frameId: 0, capturedAt: 100, body: '1234567890123456', url: 'http://a', topUrl: 'http://b' },
      { id: 'short-body', tabId: 1, frameId: 0, capturedAt: 100, body: 'short', url: 'http://a', topUrl: 'http://b' },
      { id: 'valid', tabId: 1, frameId: 0, frameUrl: 'http://a', topUrl: 'http://b', capturedAt: 100, body: '1234567890123456', url: 'http://a' },
    ] as unknown as CachedSubtitleEntry[];

    const { entries } = pruneAndEnforceBounds(malformedEntries, 200);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe('valid');
  });

  it('enforces per-tab bounds (max 5 entries per tab)', async () => {
    const now = 100_000;
    const entries: CachedSubtitleEntry[] = [];
    for (let i = 0; i < 8; i++) {
      entries.push({
        id: `entry-${i}`,
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com',
        topUrl: 'https://example.com',
        capturedAt: now + i * 1000,
        url: `https://example.com/sub${i}.vtt`,
        body: `WEBVTT\n\n00:00.000 --> 00:01.000\nSubtitle ${i}`,
      });
    }

    const { entries: pruned } = pruneAndEnforceBounds(entries, now + 10_000);
    expect(pruned).toHaveLength(MAX_ENTRIES_PER_TAB);
    // Preserves the newest 5 (entries 7, 6, 5, 4, 3)
    expect(pruned.map((e) => e.id)).toEqual([
      'entry-7',
      'entry-6',
      'entry-5',
      'entry-4',
      'entry-3',
    ]);
  });

  it('enforces global bounds (max 30 entries) and evicts oldest with stable tie-break', async () => {
    const now = 100_000;
    const entries: CachedSubtitleEntry[] = [];
    for (let i = 0; i < 40; i++) {
      entries.push({
        id: `global-${String(i).padStart(2, '0')}`,
        tabId: i, // distinct tabs so per-tab cap does not trigger
        frameId: 0,
        frameUrl: 'https://example.com',
        topUrl: 'https://example.com',
        capturedAt: now + i * 100,
        url: `https://example.com/sub${i}.vtt`,
        body: `WEBVTT\n\n00:00.000 --> 00:01.000\nSubtitle ${i}`,
      });
    }

    const { entries: pruned } = pruneAndEnforceBounds(entries, now + 5000);
    expect(pruned).toHaveLength(MAX_GLOBAL_ENTRIES);
    // Kept newest 30
    expect(pruned[0]?.id).toBe('global-39');
    expect(pruned[pruned.length - 1]?.id).toBe('global-10');
  });

  it('enforces total byte budget and evicts oldest when byte limit exceeded', () => {
    const now = 100_000;
    const largeBody = 'A'.repeat(800 * 1024); // 800 KB per body
    const entries: CachedSubtitleEntry[] = [];
    for (let i = 0; i < 8; i++) {
      entries.push({
        id: `large-${i}`,
        tabId: i,
        frameId: 0,
        frameUrl: 'https://example.com',
        topUrl: 'https://example.com',
        capturedAt: now + i * 1000,
        url: `https://example.com/${i}`,
        body: largeBody,
      });
    }

    // 8 * 800 KB = 6.4 MB > MAX_TOTAL_CACHE_BYTES (5 MB)
    const { entries: pruned } = pruneAndEnforceBounds(entries, now + 10_000);
    const measured = measureRecordBytes(pruned);
    expect(measured).toBeLessThanOrEqual(MAX_TOTAL_CACHE_BYTES);
    // Oldest (large-0, large-1, etc.) were evicted
    expect(pruned.some((e) => e.id === 'large-0')).toBe(false);
    expect(pruned.some((e) => e.id === 'large-7')).toBe(true);
  });

  it('deterministic equal-capturedAt eviction: winner and loser determined independently of Math.random', () => {
    const now = 100_000;
    // 6 entries on tab 1 with the identical capturedAt, but inverted random IDs vs stable url ordering
    const entries: CachedSubtitleEntry[] = [
      {
        id: '1:0:100000:zzz_should_lose', // Alphabetically highest random ID
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_0', // lowest stable url
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 0',
      },
      {
        id: '1:0:100000:yyy',
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_1',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 1',
      },
      {
        id: '1:0:100000:xxx',
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_2',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 2',
      },
      {
        id: '1:0:100000:www',
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_3',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 3',
      },
      {
        id: '1:0:100000:vvv',
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_4',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 4',
      },
      {
        id: '1:0:100000:aaa_should_win', // Alphabetically lowest random ID
        tabId: 1,
        frameId: 0,
        frameUrl: 'https://example.com/player',
        topUrl: 'https://example.com/watch',
        capturedAt: now,
        url: 'https://example.com/sub_5', // highest stable url
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 5',
      },
    ];

    // Trigger actual per-tab bound eviction (MAX_ENTRIES_PER_TAB = 5, so 1 entry must be evicted)
    const { entries: pruned } = pruneAndEnforceBounds(entries, now + 1000);
    expect(pruned).toHaveLength(MAX_ENTRIES_PER_TAB);

    // sub_5 (with lowest random id 'aaa') is retained because stable url wins!
    expect(pruned.some((e) => e.url === 'https://example.com/sub_5')).toBe(true);
    // sub_0 (with highest random id 'zzz') was evicted because stable url is lowest!
    expect(pruned.some((e) => e.url === 'https://example.com/sub_0')).toBe(false);

    // Also verify that when all stable fields are equal, comparator returns 0
    const entryCopyA = { ...entries[0]!, id: 'rand_1' };
    const entryCopyB = { ...entries[0]!, id: 'rand_2' };
    expect(compareEntriesNewestFirst(entryCopyA, entryCopyB)).toBe(0);
    expect(compareEntriesOldestFirst(entryCopyA, entryCopyB)).toBe(0);
  });

  it('stored corruption tests: rejects oversize fields, non-web URLs, multi-byte data, and asserts budget', () => {
    const now = 100_000;
    const multiByteBody = 'WEBVTT\n\n00:00.000 --> 00:01.000\n字幕测试中文🚀🌟'.repeat(5);

    // Corrupted entries
    const corruptEntries = [
      // Oversize id (> 128)
      { id: 'x'.repeat(130), tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody },
      // Oversize documentId (> 128)
      { id: '1', documentId: 'd'.repeat(130), tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody },
      // Non-web URL (javascript:)
      { id: '2', tabId: 1, frameId: 0, frameUrl: 'javascript:alert(1)', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody },
      // Non-web URL (data:)
      { id: '3', tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'data:text/html', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody },
      // Oversize lang (> 64)
      { id: '4', tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody, lang: 'l'.repeat(70) },
      // Oversize vid (> 128)
      { id: '5', tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub', body: multiByteBody, vid: 'v'.repeat(130) },
      // Valid multi-byte entry
      { id: 'valid-cjk', tabId: 1, frameId: 0, frameUrl: 'https://a.com', topUrl: 'https://a.com', capturedAt: now, url: 'https://a.com/sub.vtt', body: multiByteBody },
    ] as unknown as CachedSubtitleEntry[];

    const { entries: repaired } = pruneAndEnforceBounds(corruptEntries, now + 1000);
    expect(repaired).toHaveLength(1);
    expect(repaired[0]?.id).toBe('valid-cjk');
    expect(measureRecordBytes(repaired)).toBeLessThanOrEqual(MAX_TOTAL_CACHE_BYTES);
  });

  it('decisive UTF-8 tests: multi-byte body whose JS length is under limit but UTF-8 bytes exceed limit is rejected in both ingestion and repair, and validates full record budget', async () => {
    const now = 100_000;
    // Chinese character '中' is 1 JS character but 3 UTF-8 bytes.
    // 400,000 characters: JS length = 400,000 < MAX_ENTRY_BODY_BYTES (1,048,576).
    // UTF-8 bytes = 1,200,000 > MAX_ENTRY_BODY_BYTES (1,048,576).
    const multiByteOversizeBody = '中'.repeat(400_000);
    expect(multiByteOversizeBody.length).toBeLessThan(MAX_ENTRY_BODY_BYTES);
    expect(getUtf8ByteLength(multiByteOversizeBody)).toBeGreaterThan(MAX_ENTRY_BODY_BYTES);

    // 1. Incoming record rejection: validatePayloadSchema fails, no committed entry
    const recordRes = await recordSniffedPayload(
      { url: 'https://example.com/oversize.vtt', body: multiByteOversizeBody },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com/watch' },
    );
    expect(recordRes.ok).toBe(false);
    expect(recordRes.ignored).toBe(true);
    // Storage must have no committed entry
    const stored = await mockStorage.get(SNIFF_CACHE_KEY);
    expect(stored[SNIFF_CACHE_KEY]).toBeUndefined();

    // 2. Persisted repair rejection: isValidCachedEntry fails and prunes entry
    const corruptPersisted: CachedSubtitleEntry = {
      id: 'corrupt-cjk',
      tabId: 1,
      frameId: 0,
      frameUrl: 'https://example.com/watch',
      topUrl: 'https://example.com/watch',
      capturedAt: now,
      url: 'https://example.com/sub.vtt',
      body: multiByteOversizeBody,
    };
    expect(isValidCachedEntry(corruptPersisted)).toBe(false);
    const { entries: repaired } = pruneAndEnforceBounds([corruptPersisted], now);
    expect(repaired).toHaveLength(0);

    // 3. Full serialized record budget with valid multi-byte content
    // Create 8 entries with valid multi-byte body (each 690 KB UTF-8, within 1 MB limit)
    // 8 * 690 KB = 5.52 MB > MAX_TOTAL_CACHE_BYTES (5 MB)
    const validCjkBody = '中'.repeat(230_000); // 230,000 * 3 = 690,000 bytes (< 1 MB)
    const multiByteEntries: CachedSubtitleEntry[] = [];
    for (let i = 0; i < 8; i++) {
      multiByteEntries.push({
        id: `cjk-${i}`,
        tabId: i,
        frameId: 0,
        frameUrl: 'https://example.com',
        topUrl: 'https://example.com',
        capturedAt: now + i * 1000,
        url: `https://example.com/sub_${i}.vtt`,
        body: validCjkBody,
      });
    }

    const { entries: budgeted, modified } = pruneAndEnforceBounds(multiByteEntries, now + 10_000);
    expect(modified).toBe(true);
    expect(measureRecordBytes(budgeted)).toBeLessThanOrEqual(MAX_TOTAL_CACHE_BYTES);
    // Oldest entries (cjk-0, cjk-1) were pruned
    expect(budgeted.some((e) => e.id === 'cjk-0')).toBe(false);
    expect(budgeted.some((e) => e.id === 'cjk-7')).toBe(true);
  });

  it('barrier-controlled seed-requiring-repair then record: proves queued record and clear cannot begin while repair write is blocked', async () => {
    const now = Date.now();

    // 1. Seed storage with:
    // - Entry 1: expired entry that triggers repair
    // - Entry 2: valid old entry
    const expiredEntry: CachedSubtitleEntry = {
      id: 'expired-entry',
      tabId: 10,
      frameId: 0,
      frameUrl: 'https://example.com/watch',
      topUrl: 'https://example.com/watch',
      capturedAt: now - (MAX_ENTRY_AGE_MS + 10_000), // expired
      url: 'https://example.com/sub-old.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nExpired sub',
    };
    const validOldEntry: CachedSubtitleEntry = {
      id: 'valid-old-entry',
      tabId: 10,
      frameId: 0,
      frameUrl: 'https://example.com/watch',
      topUrl: 'https://example.com/watch',
      capturedAt: now - 5000, // valid
      url: 'https://example.com/sub-valid.vtt',
      body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nValid old sub',
    };

    mockStorage.setRaw({
      [SNIFF_CACHE_KEY]: {
        version: SNIFF_CACHE_VERSION,
        entries: [expiredEntry, validOldEntry],
      },
    });

    // 2. Barrier control on mockStorage.set during lazy repair
    let releaseRepairWrite!: () => void;
    const repairBarrier = new Promise<void>((resolve) => {
      releaseRepairWrite = resolve;
    });

    let repairSetCalled = false;
    let recordSetAttempted = false;
    let clearAttempted = false;
    let setCallCount = 0;

    mockStorage.set = vi.fn().mockImplementation((items: Record<string, unknown>) => {
      setCallCount++;
      if (setCallCount === 1) {
        // First set call is the lazy repair write: hold it at the barrier!
        repairSetCalled = true;
        return repairBarrier.then(() => {
          Object.assign(mockStorage.raw, items);
        });
      }
      const currentRecord = items[SNIFF_CACHE_KEY] as SniffCacheRecord | undefined;
      if (currentRecord?.entries?.some((e: CachedSubtitleEntry) => e.url === 'https://example.com/sub-new.vtt')) {
        recordSetAttempted = true;
      }
      Object.assign(mockStorage.raw, items);
      return Promise.resolve();
    });

    // 3. Initiate getLatestSniffedPayload (triggers lazy repair)
    const readPromise = getLatestSniffedPayload(10, 'https://example.com/watch');

    // 4. Immediately queue a recordSniffedPayload and clearSniffedPayloads
    let recordSettled = false;
    const recordPromise = recordSniffedPayload(
      {
        url: 'https://example.com/sub-new.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nNew subtitle text',
      },
      { tabId: 10, frameId: 0, topUrl: 'https://example.com/watch', capturedAt: now },
    ).then((res) => {
      recordSettled = true;
      return res;
    });

    let clearSettled = false;
    const clearPromise = clearSniffedPayloads(99).then(() => {
      clearSettled = true;
    });

    // Wait microtasks / timer: neither record nor clear can begin or settle while repair is blocked!
    await new Promise((r) => setTimeout(r, 15));
    expect(repairSetCalled).toBe(true);
    expect(recordSettled).toBe(false);
    expect(recordSetAttempted).toBe(false);
    expect(clearSettled).toBe(false);

    // 5. Release the repair barrier
    releaseRepairWrite();

    const [readResult, recordResult] = await Promise.all([readPromise, recordPromise, clearPromise]);
    expect(recordResult.ok).toBe(true);
    expect(readResult?.body).toContain('Valid old sub');

    // 6. Check authoritative stored record in storage via mockStorage.get and mockStorage.raw:
    // Expired entry was dropped, valid old entry preserved, and new entry appended!
    const getResult = await mockStorage.get(SNIFF_CACHE_KEY);
    const authoritativeRecord = getResult[SNIFF_CACHE_KEY] as SniffCacheRecord;
    expect(authoritativeRecord).toBeDefined();
    const finalIds = authoritativeRecord.entries.map((e: CachedSubtitleEntry) => e.id);
    expect(finalIds).not.toContain('expired-entry');
    expect(finalIds).toContain('valid-old-entry');
    expect(authoritativeRecord.entries.some((e: CachedSubtitleEntry) => e.url === 'https://example.com/sub-new.vtt')).toBe(true);

    // Also verify via public cache read
    const latest = await getLatestSniffedPayload(10, 'https://example.com/watch');
    expect(latest?.url).toBe('https://example.com/sub-new.vtt');
  });

  it('preserves concurrent records sequentially without overwriting', async () => {
    const now = Date.now();
    const p1 = recordSniffedPayload(
      { url: 'https://example.com/1.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 1' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com/video', capturedAt: now },
    );
    const p2 = recordSniffedPayload(
      { url: 'https://example.com/2.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub 2' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com/video', capturedAt: now + 50 },
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });

    // The newest (Sub 2) should be returned
    const best = await getLatestSniffedPayload(1, 'https://example.com/video');
    expect(best?.url).toBe('https://example.com/2.vtt');
    expect(best?.body).toContain('Sub 2');
  });

  it('recovers cleanly from storage failures without poisoning subsequent operations', async () => {
    const now = Date.now();
    mockStorage.set.mockRejectedValueOnce(new Error('QuotaExceededError'));

    // Failed operation returns structured failure
    const failRes = await recordSniffedPayload(
      { url: 'https://example.com/sub.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nFailed body' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com', capturedAt: now },
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain('QuotaExceededError');

    // Subsequent operation succeeds
    const successRes = await recordSniffedPayload(
      { url: 'https://example.com/sub2.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSuccess body' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com', capturedAt: now + 50 },
    );
    expect(successRes).toEqual({ ok: true });

    const item = await getLatestSniffedPayload(1, 'https://example.com');
    expect(item?.body).toContain('Success body');
  });

  it('clearTab removes payloads for specific tab only', async () => {
    const now = Date.now();
    await recordSniffedPayload(
      { url: 'https://example.com/1.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nTab 1' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com', capturedAt: now },
    );
    await recordSniffedPayload(
      { url: 'https://example.com/2.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nTab 2' },
      { tabId: 2, frameId: 0, topUrl: 'https://example.com', capturedAt: now + 50 },
    );

    await clearSniffedPayloads(1);

    expect(await getLatestSniffedPayload(1, 'https://example.com')).toBeNull();
    const tab2Item = await getLatestSniffedPayload(2, 'https://example.com');
    expect(tab2Item?.body).toContain('Tab 2');
  });

  it('clearAllSniffCache clears all session entries', async () => {
    const now = Date.now();
    await recordSniffedPayload(
      { url: 'https://example.com/1.vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com', capturedAt: now },
    );

    await clearAllSniffCache();
    expect(mockStorage.remove).toHaveBeenCalledWith(SNIFF_CACHE_KEY);
  });

  it('child-frame attribution is eligible tab-wide when topUrl matches', async () => {
    const now = Date.now();
    // Child iframe with frameId: 3, frameUrl: player.iframe.com, but topUrl matches tab
    await recordSniffedPayload(
      { url: 'https://player.iframe.com/timedtext', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nChild frame sub' },
      { tabId: 10, frameId: 3, frameUrl: 'https://player.iframe.com/embed', topUrl: 'https://main.site.com/watch?v=abc', capturedAt: now },
    );

    const hit = await getLatestSniffedPayload(10, 'https://main.site.com/watch?v=abc#t=30');
    expect(hit).not.toBeNull();
    expect(hit?.body).toContain('Child frame sub');
  });

  it('ignores URL fragments during matching and skips mismatched YouTube vids', async () => {
    const now = Date.now();
    await recordSniffedPayload(
      { url: 'https://youtube.com/timedtext?v=vid1', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nVid 1', vid: 'vid1' },
      { tabId: 5, frameId: 0, topUrl: 'https://youtube.com/watch?v=vid1', capturedAt: now },
    );

    // 1. Same page URL with fragment matches
    const hitWithFragment = await getLatestSniffedPayload(5, 'https://youtube.com/watch?v=vid1#comment-section', 'vid1');
    expect(hitWithFragment).not.toBeNull();
    expect(hitWithFragment?.vid).toBe('vid1');

    // 2. Different tab skips
    const wrongTab = await getLatestSniffedPayload(6, 'https://youtube.com/watch?v=vid1', 'vid1');
    expect(wrongTab).toBeNull();

    // 3. Different top page skips
    const wrongPage = await getLatestSniffedPayload(5, 'https://youtube.com/watch?v=different_vid', 'vid1');
    expect(wrongPage).toBeNull();

    // 4. Mismatched YouTube vid skips
    const mismatchedVid = await getLatestSniffedPayload(5, 'https://youtube.com/watch?v=vid1', 'vid2');
    expect(mismatchedVid).toBeNull();
  });

  it('rejects oversized or invalid payload schema without storing', async () => {
    // Body too short (< 16 chars)
    const shortRes = await recordSniffedPayload(
      { url: 'https://example.com/short', body: 'short' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com' },
    );
    expect(shortRes.ok).toBe(false);
    expect(shortRes.ignored).toBe(true);

    // Non-http(s) URL
    const jsRes = await recordSniffedPayload(
      { url: 'javascript:alert(1)', body: '1234567890123456' },
      { tabId: 1, frameId: 0, topUrl: 'https://example.com' },
    );
    expect(jsRes.ok).toBe(false);

    // Storage remains untouched
    expect(mockStorage.set).not.toHaveBeenCalled();
  });
});
