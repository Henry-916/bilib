import { describe, expect, it } from 'vitest';
import { getReferenceNavigationUrl, type MessageReference } from './references';

describe('MessageReference navigation target URL contract', () => {
  it('derives canonical Bilibili navigation URL for P1 with explicit p=1 and floored whole-seconds timestamp', () => {
    const refP1AbsentP: MessageReference = {
      id: 'knowledge:chunk_1',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi',
      video: { tid: 'bilibili', vid: 'BV1multi' },
      title: 'Course Intro',
      url: 'https://www.bilibili.com/video/BV1multi',
      fromMs: 25789,
      toMs: 30000,
    };

    const targetUrl = getReferenceNavigationUrl(refP1AbsentP);
    expect(targetUrl).toBe('https://www.bilibili.com/video/BV1multi?p=1&t=25');

    // Source URL and title remain unmutated raw citation data
    expect(refP1AbsentP.url).toBe('https://www.bilibili.com/video/BV1multi');
    expect(refP1AbsentP.title).toBe('Course Intro');

    // Also explicit ?p=1 in URL produces same canonical navigation target
    const refP1ExplicitP: MessageReference = {
      ...refP1AbsentP,
      url: 'https://www.bilibili.com/video/BV1multi?p=1',
      fromMs: 0,
    };
    expect(getReferenceNavigationUrl(refP1ExplicitP)).toBe('https://www.bilibili.com/video/BV1multi?p=1&t=0');
  });

  it('derives canonical Bilibili navigation URL for P2 with p=2 and floored whole-seconds timestamp', () => {
    const refP2: MessageReference = {
      id: 'knowledge:chunk_2',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi_2',
      video: { tid: 'bilibili', vid: 'BV1multi_2' },
      title: 'Course Part 2',
      url: 'https://www.bilibili.com/video/BV1multi?p=2',
      fromMs: 125999,
      toMs: 130000,
    };

    const targetUrl = getReferenceNavigationUrl(refP2);
    expect(targetUrl).toBe('https://www.bilibili.com/video/BV1multi?p=2&t=125');
  });

  it('fails closed (returns null) on part mismatch between video identity and source URL', () => {
    // video is P2 (BV1multi_2), but url is P1 without p
    const mismatchedRef1: MessageReference = {
      id: 'knowledge:chunk_bad1',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi_2',
      video: { tid: 'bilibili', vid: 'BV1multi_2' },
      title: 'Course Part 2',
      url: 'https://www.bilibili.com/video/BV1multi',
      fromMs: 1000,
      toMs: 2000,
    };
    expect(getReferenceNavigationUrl(mismatchedRef1)).toBeNull();

    // video is P1 (BV1multi), but url is ?p=2
    const mismatchedRef2: MessageReference = {
      id: 'knowledge:chunk_bad2',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi',
      video: { tid: 'bilibili', vid: 'BV1multi' },
      title: 'Course Part 1',
      url: 'https://www.bilibili.com/video/BV1multi?p=2',
      fromMs: 1000,
      toMs: 2000,
    };
    expect(getReferenceNavigationUrl(mismatchedRef2)).toBeNull();

    // video is P2, but url is ?p=3
    const mismatchedRef3: MessageReference = {
      id: 'knowledge:chunk_bad3',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi_2',
      video: { tid: 'bilibili', vid: 'BV1multi_2' },
      title: 'Course Part 2',
      url: 'https://www.bilibili.com/video/BV1multi?p=3',
      fromMs: 1000,
      toMs: 2000,
    };
    expect(getReferenceNavigationUrl(mismatchedRef3)).toBeNull();
  });

  it('fails closed (returns null) on malformed URLs or invalid part parameters', () => {
    const base: MessageReference = {
      id: 'knowledge:chunk_malformed',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi',
      video: { tid: 'bilibili', vid: 'BV1multi' },
      title: 'Course',
      url: 'https://www.bilibili.com/video/BV1multi?p=0',
      fromMs: 1000,
      toMs: 2000,
    };
    expect(getReferenceNavigationUrl(base)).toBeNull();
    expect(getReferenceNavigationUrl({ ...base, url: 'https://www.bilibili.com/video/BV1multi?p=abc' })).toBeNull();
    expect(getReferenceNavigationUrl({ ...base, url: 'https://www.bilibili.com/video/BV1multi?p=-1' })).toBeNull();
    expect(getReferenceNavigationUrl({ ...base, url: 'not-a-url' })).toBeNull();
  });

  it('fails closed (returns null) on non-Bilibili references', () => {
    const ytRef: MessageReference = {
      id: 'knowledge:yt_chunk',
      kind: 'video',
      sourceId: 'source:video:youtube:vid123',
      video: { tid: 'youtube', vid: 'vid123' },
      title: 'YT Video',
      url: 'https://www.youtube.com/watch?v=vid123',
      fromMs: 5000,
      toMs: 10000,
    };
    expect(getReferenceNavigationUrl(ytRef)).toBeNull();
  });

  it('fails closed (returns null) on negative or non-finite fromMs', () => {
    const validP1: MessageReference = {
      id: 'knowledge:chunk_1',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi',
      video: { tid: 'bilibili', vid: 'BV1multi' },
      title: 'Course Intro',
      url: 'https://www.bilibili.com/video/BV1multi',
      fromMs: -500,
      toMs: 3000,
    };
    expect(getReferenceNavigationUrl(validP1)).toBeNull();
    expect(getReferenceNavigationUrl({ ...validP1, fromMs: Number.NaN })).toBeNull();
    expect(getReferenceNavigationUrl({ ...validP1, fromMs: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it('supports legacy references without video if sourceId agrees with URL, but does not trust arbitrary sourceId', () => {
    // Legacy reference without video: sourceId is canonical and matches URL
    const legacyValid: MessageReference = {
      id: 'knowledge:chunk_leg',
      kind: 'video',
      sourceId: 'source:video:bilibili:BV1multi_2',
      title: 'Course Part 2',
      url: 'https://www.bilibili.com/video/BV1multi?p=2',
      fromMs: 10000,
      toMs: 15000,
    };
    expect(getReferenceNavigationUrl(legacyValid)).toBe('https://www.bilibili.com/video/BV1multi?p=2&t=10');

    // Legacy reference with arbitrary sourceId: fails closed
    const legacyArbitrary: MessageReference = {
      ...legacyValid,
      sourceId: 'arbitrary-source-id-123',
    };
    expect(getReferenceNavigationUrl(legacyArbitrary)).toBeNull();

    // Present video takes precedence over arbitrary sourceId
    const presentVideoWithArbitrarySourceId: MessageReference = {
      id: 'knowledge:chunk_mixed',
      kind: 'video',
      sourceId: 'arbitrary-source-id-123',
      video: { tid: 'bilibili', vid: 'BV1multi_2' },
      title: 'Course Part 2',
      url: 'https://www.bilibili.com/video/BV1multi?p=2',
      fromMs: 10000,
      toMs: 15000,
    };
    expect(getReferenceNavigationUrl(presentVideoWithArbitrarySourceId)).toBe(
      'https://www.bilibili.com/video/BV1multi?p=2&t=10',
    );
  });
});
