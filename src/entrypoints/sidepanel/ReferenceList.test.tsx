import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import type { VideoInfo } from '@/core/transcript';
import {
  ReferenceList,
  buildReferenceTimestampNavigationUrl,
  dedupeReferences,
  formatReferenceRange,
  getReferenceNavigationUrl,
  handleReferenceTimeAction,
  isCurrentVideoReference,
  normalizeUrlForComparison,
  openExternalUrl,
  type MessageReferenceWithVideo,
} from './ReferenceList';

function makeReference(overrides: Partial<MessageReferenceWithVideo> = {}): MessageReferenceWithVideo {
  return {
    id: 'knowledge:chunk-1',
    kind: 'video',
    sourceId: 'source:video:youtube:vid-123',
    documentId: 'doc-1',
    chunkId: 'chunk-1',
    projectId: 'proj-1',
    title: 'TypeScript 5.0 完全解析',
    url: 'https://www.youtube.com/watch?v=vid-123',
    fromMs: 65000,
    toMs: 125000,
    ...overrides,
  };
}

describe('ReferenceList Component & Interaction Layer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('title and link URL attributes', () => {
    it('renders source title as safe external link with correct URL, target, and rel attributes', () => {
      const ref = makeReference({
        title: 'React 19 全新特性讲解',
        url: 'https://www.youtube.com/watch?v=react19',
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const links = renderer.root.findAllByProps({ 'data-testid': 'reference-title-link' });
      expect(links).toHaveLength(1);

      const link = links[0]!;
      expect(link.props.href).toBe('https://www.youtube.com/watch?v=react19');
      expect(link.props.target).toBe('_blank');
      expect(link.props.rel).toBe('noopener noreferrer');
      expect(link.props.title).toBe('React 19 全新特性讲解');

      // Check text inside the link
      const textSpan = link.find(
        (node) =>
          typeof node.props.className === 'string' &&
          node.props.className.includes('truncate font-medium'),
      );
      expect(textSpan).toBeDefined();
      expect(textSpan?.children).toContain('React 19 全新特性讲解');
    });

    it('falls back to URL when title is empty', () => {
      const ref = makeReference({
        title: '',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const link = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
      expect(link.props.href).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
      expect(link.props.title).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
    });

    it('falls back to plain text title when url is empty', () => {
      const ref = makeReference({
        title: '离线知识库来源',
        url: '',
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const textFallback = renderer.root.findByProps({ 'data-testid': 'reference-title-text' });
      expect(textFallback.children).toContain('离线知识库来源');
    });
  });

  describe('defensive deduplication', () => {
    it('dedupes references by id in dedupeReferences function', () => {
      const refA1 = makeReference({ id: 'ref-a', title: 'Video A (v1)' });
      const refA2 = makeReference({ id: 'ref-a', title: 'Video A (v2)' });
      const refB = makeReference({ id: 'ref-b', title: 'Video B' });

      const deduped = dedupeReferences([refA1, refB, refA2]);
      expect(deduped).toHaveLength(2);
      expect(deduped.map((r) => r.id)).toEqual(['ref-a', 'ref-b']);
      expect(deduped[0]?.title).toBe('Video A (v1)');
    });

    it('dedupes defensively by id in rendered component UI', () => {
      const ref1 = makeReference({ id: 'ref-unique-1', title: 'First Source' });
      const ref2 = makeReference({ id: 'ref-unique-2', title: 'Second Source' });
      const ref1Dup = makeReference({ id: 'ref-unique-1', title: 'Duplicate First' });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref1, ref2, ref1Dup]} />);
      });

      const items = renderer.root.findAllByProps({ 'data-testid': 'reference-item' });
      expect(items).toHaveLength(2);

      const links = renderer.root.findAllByProps({ 'data-testid': 'reference-title-link' });
      expect(links).toHaveLength(2);
      expect(links[0]?.props.title).toBe('First Source');
      expect(links[1]?.props.title).toBe('Second Source');
    });

    it('renders null when references array is empty or falsy', () => {
      let renderer1!: ReactTestRenderer;
      let renderer2!: ReactTestRenderer;
      act(() => {
        renderer1 = create(<ReferenceList references={[]} />);
        renderer2 = create(<ReferenceList references={undefined} />);
      });

      expect(renderer1.toJSON()).toBeNull();
      expect(renderer2.toJSON()).toBeNull();
    });
  });

  describe('timestamp formatted range', () => {
    it('formats mm:ss - mm:ss range correctly', () => {
      // 65000 ms -> 01:05, 125000 ms -> 02:05
      expect(formatReferenceRange(65000, 125000)).toBe('01:05 - 02:05');
    });

    it('formats hours hh:mm:ss - hh:mm:ss range correctly', () => {
      // 3600000 ms -> 1:00:00, 3661000 ms -> 1:01:01
      expect(formatReferenceRange(3600000, 3661000)).toBe('1:00:00 - 1:01:01');
    });

    it('formats single fromMs timestamp when toMs is missing', () => {
      expect(formatReferenceRange(15000, undefined)).toBe('00:15');
      expect(formatReferenceRange(15000, null)).toBe('00:15');
    });

    it('handles toMs only gracefully', () => {
      expect(formatReferenceRange(undefined, 45000)).toBe('00:00 - 00:45');
    });

    it('returns null when timestamps are missing or invalid', () => {
      expect(formatReferenceRange(undefined, undefined)).toBeNull();
      expect(formatReferenceRange(null, null)).toBeNull();
      expect(formatReferenceRange(Number.NaN, Number.NaN)).toBeNull();
      expect(formatReferenceRange(-1, -1)).toBeNull();
    });

    it('renders formatted timestamp range on the chip', () => {
      const ref = makeReference({
        fromMs: 65000,
        toMs: 125000,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      const span = chip.findByType('span');
      expect(span.children).toContain('01:05 - 02:05');
    });

    it('gracefully omits the timestamp chip when fromMs and toMs are missing', () => {
      const ref = makeReference({
        fromMs: undefined as unknown as number,
        toMs: undefined as unknown as number,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(chips).toHaveLength(0);

      // Title link is still rendered
      const links = renderer.root.findAllByProps({ 'data-testid': 'reference-title-link' });
      expect(links).toHaveLength(1);
    });
  });

  describe('timestamp chip accessibility and copy (P4-2C review corrections)', () => {
    const activeVideo: VideoInfo = {
      tid: 'youtube',
      vid: 'vid-123',
      url: 'https://www.youtube.com/watch?v=vid-123',
      title: 'Current Active Video',
      durationMs: 300000,
    };

    it('uses "跳转到时间 …" copy when reference belongs to current video', () => {
      const currentRef = makeReference({
        sourceId: 'source:video:youtube:vid-123',
        url: 'https://www.youtube.com/watch?v=vid-123',
        fromMs: 65000,
        toMs: 125000,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[currentRef]} currentVideo={activeVideo} />);
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip.props.title).toBe('跳转到时间 01:05 - 02:05');
      expect(chip.props['aria-label']).toBe('跳转到时间 01:05 - 02:05');

      const item = renderer.root.findByProps({ 'data-testid': 'reference-item' });
      expect(item.props.style?.boxShadow).toBe('inset 2px 0 0 0 var(--vsub-cue-bar)');
    });

    it('uses "打开来源，引用时间 …" copy when reference belongs to another video', () => {
      const otherRef = makeReference({
        sourceId: 'source:video:youtube:other-video',
        url: 'https://www.youtube.com/watch?v=other-video',
        fromMs: 40000,
        toMs: 80000,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[otherRef]} currentVideo={activeVideo} />);
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip.props.title).toBe('打开来源，引用时间 00:40 - 01:20');
      expect(chip.props['aria-label']).toBe('打开来源，引用时间 00:40 - 01:20');

      const item = renderer.root.findByProps({ 'data-testid': 'reference-item' });
      expect(item.props.style?.boxShadow).toBeUndefined();
    });

    it('uses neutral "打开来源，引用时间 …" copy when action state / currentVideo is omitted', () => {
      const ref = makeReference({
        fromMs: 65000,
        toMs: 125000,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} />);
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip.props.title).toBe('打开来源，引用时间 01:05 - 02:05');
      expect(chip.props['aria-label']).toBe('打开来源，引用时间 01:05 - 02:05');
    });

    it('respects explicit getActionMode prop when supplied', () => {
      const ref = makeReference({
        fromMs: 10000,
        toMs: 20000,
      });

      let renderer1!: ReactTestRenderer;
      let renderer2!: ReactTestRenderer;

      act(() => {
        renderer1 = create(<ReferenceList references={[ref]} getActionMode={() => 'seek'} />);
        renderer2 = create(<ReferenceList references={[ref]} getActionMode={() => 'open'} />);
      });

      const chip1 = renderer1.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip1.props.title).toBe('跳转到时间 00:10 - 00:20');

      const chip2 = renderer2.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip2.props.title).toBe('打开来源，引用时间 00:10 - 00:20');
    });
  });

  describe('chip calls handler with ref', () => {
    it('calls onReferenceTime with the exact reference when clicked', () => {
      const onReferenceTime = vi.fn();
      const ref = makeReference({
        id: 'ref-click-test',
        title: '点击跳转测试',
        fromMs: 30000,
        toMs: 60000,
      });

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ReferenceList references={[ref]} onReferenceTime={onReferenceTime} />);
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });

      const stopPropagation = vi.fn();
      const preventDefault = vi.fn();
      act(() => {
        chip.props.onClick({ stopPropagation, preventDefault });
      });

      expect(preventDefault).toHaveBeenCalled();
      expect(stopPropagation).toHaveBeenCalled();
      expect(onReferenceTime).toHaveBeenCalledTimes(1);
      expect(onReferenceTime).toHaveBeenCalledWith(ref);
    });
  });

  describe('URL normalization helper', () => {
    it('trims hash fragments', () => {
      expect(normalizeUrlForComparison('https://example.com/watch?id=1#t=30s')).toBe(
        'https://example.com/watch?id=1',
      );
    });

    it('trims trailing slashes on non-root paths', () => {
      expect(normalizeUrlForComparison('https://example.com/watch/?id=1')).toBe(
        'https://example.com/watch?id=1',
      );
    });

    it('preserves and sorts query parameters', () => {
      expect(normalizeUrlForComparison('https://example.com/watch?b=2&a=1')).toBe(
        'https://example.com/watch?a=1&b=2',
      );
    });

    it('strictly preserves different query IDs', () => {
      const url1 = normalizeUrlForComparison('https://generic.site/watch?id=1');
      const url2 = normalizeUrlForComparison('https://generic.site/watch?id=2');
      expect(url1).not.toBe(url2);
    });
  });

  describe('Current-video determination & App interaction (P4-2C review corrections)', () => {
    const currentVideo: VideoInfo = {
      tid: 'youtube',
      vid: 'vid-123',
      url: 'https://www.youtube.com/watch?v=vid-123',
      title: 'Current Active Video',
      durationMs: 300000,
    };

    const genericVideo: VideoInfo = {
      tid: 'generic',
      vid: 'gen-456',
      url: 'https://generic.site/video/player?id=gen-456',
      title: 'Generic Video',
      durationMs: 120000,
    };

    it('trusted same source by canonical sourceId does seek', () => {
      const seek = vi.fn();
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const ref = makeReference({
        sourceId: 'source:video:youtube:vid-123',
        url: 'https://www.youtube.com/watch?v=vid-123',
        fromMs: 25000,
      });

      expect(isCurrentVideoReference(ref, currentVideo)).toBe(true);

      const handler = (r: MessageReference) => {
        if (isCurrentVideoReference(r, currentVideo)) {
          seek(r.fromMs ?? 0);
        } else if (r.url) {
          openExternalUrl(r.url);
        }
      };

      handler(ref);
      expect(seek).toHaveBeenCalledWith(25000);
      expect(tabsCreate).not.toHaveBeenCalled();
    });

    it('matches same source by normalized URL (trailing slash / fragment differences)', () => {
      const refWithSlashAndHash = makeReference({
        sourceId: 'arbitrary-source-id',
        url: 'https://www.youtube.com/watch/?v=vid-123#t=10s',
      });
      expect(isCurrentVideoReference(refWithSlashAndHash, currentVideo)).toBe(true);
    });

    it('never falls back to hostname/path equality: same path but different query IDs on generic site must NOT seek', () => {
      const seek = vi.fn();
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      // Reference on the same site and same path, but different query ID
      const differentRef = makeReference({
        sourceId: 'source:video:generic:different-id',
        url: 'https://generic.site/video/player?id=different-id',
        fromMs: 15000,
      });

      expect(isCurrentVideoReference(differentRef, genericVideo)).toBe(false);

      const handler = (r: MessageReference) => {
        if (isCurrentVideoReference(r, genericVideo)) {
          seek(r.fromMs ?? 0);
        } else if (r.url) {
          openExternalUrl(r.url);
        }
      };

      handler(differentRef);
      expect(seek).not.toHaveBeenCalled();
      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'https://generic.site/video/player?id=different-id',
      });
    });

    it('same path with different v query param on YouTube must NOT seek', () => {
      const seek = vi.fn();
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const differentYtRef = makeReference({
        sourceId: 'source:video:youtube:other-vid',
        url: 'https://www.youtube.com/watch?v=other-vid',
        fromMs: 35000,
      });

      expect(isCurrentVideoReference(differentYtRef, currentVideo)).toBe(false);

      const handler = (r: MessageReference) => {
        if (isCurrentVideoReference(r, currentVideo)) {
          seek(r.fromMs ?? 0);
        } else if (r.url) {
          openExternalUrl(r.url);
        }
      };

      handler(differentYtRef);
      expect(seek).not.toHaveBeenCalled();
      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'https://www.youtube.com/watch?v=other-vid',
      });
    });

    it('returns false when current video is null', () => {
      const ref = makeReference();
      expect(isCurrentVideoReference(ref, null)).toBe(false);
    });
  });

  describe('Phase 3: Bilibili multi-P canonical timestamp navigation & current-reference matching', () => {
    const activeBiliP1: VideoInfo = {
      tid: 'bilibili',
      vid: 'BV1xx411c7mD',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: 'Course - Part 1',
      durationMs: 600000,
    };

    describe('buildReferenceTimestampNavigationUrl', () => {
      it('Bili time floor conversion: converts fromMs with Math.floor(fromMs / 1000) for P2', () => {
        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 65999, // 65.999 seconds -> 65
          toMs: 120000,
        });

        const url = buildReferenceTimestampNavigationUrl(refP2);
        expect(url).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=65');
      });

      it('Bili time floor conversion: converts fromMs 0 to t=0', () => {
        const refP2Zero = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 0,
        });
        expect(buildReferenceTimestampNavigationUrl(refP2Zero)).toBe(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=0',
        );
      });

      it('Bili time floor conversion: converts fromMs 1250 to t=1', () => {
        const refP1 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
          fromMs: 1250,
        });
        expect(buildReferenceTimestampNavigationUrl(refP1)).toBe(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=1',
        );
      });

      it('returns null for negative or non-finite fromMs (core validation)', () => {
        const refNegativeTime = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_3' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
          fromMs: -500,
        });
        expect(buildReferenceTimestampNavigationUrl(refNegativeTime)).toBeNull();

        const refNonFinite = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_3' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
          fromMs: Number.NaN,
        });
        expect(buildReferenceTimestampNavigationUrl(refNonFinite)).toBeNull();
      });

      it('supports BV..._1 as part 1 correctly', () => {
        const refP1Explicit = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_1' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
          fromMs: 30000,
        });
        expect(buildReferenceTimestampNavigationUrl(refP1Explicit)).toBe(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=30',
        );
      });

      it('disagreement regression: returns null when video and raw URL disagree on part or BVID', () => {
        // Disagree on part (video is P2, url is P1)
        const refPartMismatch = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
          fromMs: 50000,
        });
        expect(buildReferenceTimestampNavigationUrl(refPartMismatch)).toBeNull();

        // Disagree on BVID
        const refBvidMismatch = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV2yy411c7mE',
          fromMs: 50000,
        });
        expect(buildReferenceTimestampNavigationUrl(refBvidMismatch)).toBeNull();
      });

      it('fallback malformed/legacy/non-Bili behavior: returns null for YouTube reference', () => {
        const ytRef = makeReference({
          video: { tid: 'youtube', vid: 'yt-123' },
          url: 'https://www.youtube.com/watch?v=yt-123',
          fromMs: 15000,
        });
        expect(buildReferenceTimestampNavigationUrl(ytRef)).toBeNull();
      });

      it('fallback malformed/legacy/non-Bili behavior: returns null for legacy reference without video field', () => {
        const legacyRef = makeReference({
          video: undefined,
          url: 'https://www.youtube.com/watch?v=legacy-vid',
          fromMs: 25000,
        });
        expect(buildReferenceTimestampNavigationUrl(legacyRef)).toBeNull();
      });

      it('fallback malformed/legacy/non-Bili behavior: returns null for malformed vid string', () => {
        const malformedRef = makeReference({
          video: { tid: 'bilibili', vid: 'not_a_valid_bvid' },
          url: 'https://www.bilibili.com/video/not_a_valid_bvid',
          fromMs: 10000,
        });
        expect(buildReferenceTimestampNavigationUrl(malformedRef)).toBeNull();
      });
    });

    describe('getReferenceNavigationUrl', () => {
      it('prefers canonical timestamped URL for Bilibili multi-P citation', () => {
        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 80000,
        });
        expect(getReferenceNavigationUrl(refP2)).toBe(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=80',
        );
      });

      it('falls back to raw reference.url for legacy or non-Bilibili citations', () => {
        const legacyYtRef = makeReference({
          video: undefined,
          url: 'https://www.youtube.com/watch?v=sample',
          fromMs: 45000,
        });
        expect(getReferenceNavigationUrl(legacyYtRef)).toBe('https://www.youtube.com/watch?v=sample');
      });

      it('Bilibili-identity references fail-closed: returns null (no raw fallback) when core rejects validation', () => {
        // Disagreement between video (P2) and raw URL (P1)
        const mismatchedRef = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
          fromMs: 45000,
        });
        expect(getReferenceNavigationUrl(mismatchedRef)).toBeNull();

        // Negative fromMs
        const negativeTimeRef = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: -1000,
        });
        expect(getReferenceNavigationUrl(negativeTimeRef)).toBeNull();

        // Malformed p (?p=0)
        const pZeroRef = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
          fromMs: 15000,
        });
        expect(getReferenceNavigationUrl(pZeroRef)).toBeNull();

        // Nonnumeric p (?p=abc)
        const nonnumericPRef = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=abc',
          fromMs: 15000,
        });
        expect(getReferenceNavigationUrl(nonnumericPRef)).toBeNull();

        // Missing url falls back to null
        const missingUrlRef = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: '',
          fromMs: 45000,
        });
        expect(getReferenceNavigationUrl(missingUrlRef)).toBeNull();
      });

      it('legacy no-video references and non-Bili references still fall back to raw reference.url', () => {
        // Legacy no-video Bilibili
        const legacyBiliRef = makeReference({
          video: undefined,
          sourceId: 'other-source-id',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
          fromMs: 45000,
        });
        expect(getReferenceNavigationUrl(legacyBiliRef)).toBe(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
        );

        // Non-Bili YouTube
        const ytRef = makeReference({
          video: { tid: 'youtube', vid: 'yt-123' },
          url: 'https://www.youtube.com/watch?v=sample',
          fromMs: 45000,
        });
        expect(getReferenceNavigationUrl(ytRef)).toBe('https://www.youtube.com/watch?v=sample');
      });
    });

    describe('isCurrentVideoReference with video metadata & URL matching', () => {
      it('prefers reference.video exact tid+vid: matches exact current part P1', () => {
        const refP1 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          sourceId: 'arbitrary-id',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        });
        expect(isCurrentVideoReference(refP1, activeBiliP1)).toBe(true);
      });

      it('prefers reference.video exact tid+vid: never seeks P2 citation in P1', () => {
        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        });
        expect(isCurrentVideoReference(refP2, activeBiliP1)).toBe(false);
      });

      it('treats Bilibili-identity refs with unparsable/malformed URL/part or core-invalid identity as false', () => {
        // Malformed p (?p=0)
        const refP0 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
        });
        expect(isCurrentVideoReference(refP0, activeBiliP1)).toBe(false);

        // Nonnumeric p (?p=abc)
        const refPAbc = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=abc',
        });
        expect(isCurrentVideoReference(refPAbc, activeBiliP1)).toBe(false);

        // Malformed URL/path
        const refBadPath = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/read/cv123',
        });
        expect(isCurrentVideoReference(refBadPath, activeBiliP1)).toBe(false);

        // Video claims P1 (which matches activeBiliP1), but raw URL is P2
        const refDisagreement = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        });
        expect(isCurrentVideoReference(refDisagreement, activeBiliP1)).toBe(false);

        // Video claims P1, but url is for a different BVID
        const refDiffBvid = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BVother123',
        });
        expect(isCurrentVideoReference(refDiffBvid, activeBiliP1)).toBe(false);
      });

      it('P1 canonical/default URL matching: matches default URL without ?p and canonical ?p=1', () => {
        const refP1Canonical = makeReference({
          video: undefined,
          sourceId: 'other-source-id',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
        });
        // activeBiliP1 has url 'https://www.bilibili.com/video/BV1xx411c7mD' without ?p
        expect(isCurrentVideoReference(refP1Canonical, activeBiliP1)).toBe(true);

        // Vice versa: active video has ?p=1 and reference has default URL without ?p
        const activeWithP1Param: VideoInfo = {
          ...activeBiliP1,
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
        };
        const refP1Default = makeReference({
          video: undefined,
          sourceId: 'other-source-id',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        });
        expect(isCurrentVideoReference(refP1Default, activeWithP1Param)).toBe(true);
      });

      it('P1 canonical/default URL matching: does NOT match P2 URL against P1 video', () => {
        const refP2Url = makeReference({
          video: undefined,
          sourceId: 'other-source-id',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        });
        expect(isCurrentVideoReference(refP2Url, activeBiliP1)).toBe(false);
      });
    });

    describe('UI interactions: seek vs timestamp URL opening', () => {
      it('exact current P seek: clicks P1 time chip while P1 active triggers seek without opening new tab', () => {
        const onSeek = vi.fn();
        const tabsCreate = vi.fn();
        vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

        const refP1 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
          fromMs: 45000,
          toMs: 90000,
        });

        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(
            <ReferenceList
              references={[refP1]}
              currentVideo={activeBiliP1}
              onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: activeBiliP1, onSeek })}
            />,
          );
        });

        const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
        expect(chip.props.title).toBe('跳转到时间 00:45 - 01:30');

        act(() => {
          chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });

        expect(onSeek).toHaveBeenCalledWith(45000);
        expect(tabsCreate).not.toHaveBeenCalled();
      });

      it('P2 citation while P1 active opens P2 timestamp URL (not seek)', () => {
        const onSeek = vi.fn();
        const tabsCreate = vi.fn();
        vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 75400, // 75 seconds
          toMs: 120000,
        });

        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(
            <ReferenceList
              references={[refP2]}
              currentVideo={activeBiliP1}
              onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: activeBiliP1, onSeek })}
            />,
          );
        });

        const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
        expect(chip.props.title).toBe('打开来源，引用时间 01:15 - 02:00');

        act(() => {
          chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });

        // Must NOT seek P1
        expect(onSeek).not.toHaveBeenCalled();
        // Opens canonical timestamped URL
        expect(tabsCreate).toHaveBeenCalledWith({
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=75',
        });
      });

      it('source title remains raw URL without forced timestamp', () => {
        const tabsCreate = vi.fn();
        vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 75400,
          toMs: 120000,
        });

        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(<ReferenceList references={[refP2]} currentVideo={activeBiliP1} />);
        });

        const link = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
        // Raw URL preserved in href
        expect(link.props.href).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=2');

        act(() => {
          link.props.onClick({ preventDefault: vi.fn() });
        });

        // Opens raw URL without ?t=
        expect(tabsCreate).toHaveBeenCalledWith({
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        });
      });

      it('Workspace P2 time opens timestamped P2 and does not pretend to seek', () => {
        const onSeek = vi.fn();
        const tabsCreate = vi.fn();
        vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

        const refP2 = makeReference({
          video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          fromMs: 90000,
          toMs: 150000,
        });

        // Workspace mode: currentVideo is null
        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(
            <ReferenceList
              references={[refP2]}
              currentVideo={null}
              onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: null, onSeek })}
            />,
          );
        });

        const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
        expect(chip.props.title).toBe('打开来源，引用时间 01:30 - 02:30');

        act(() => {
          chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });

        expect(onSeek).not.toHaveBeenCalled();
        expect(tabsCreate).toHaveBeenCalledWith({
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=90',
        });
      });

      describe('Bilibili-identity fail-closed time action regressions (Sidepanel and Workspace)', () => {
        const invalidBiliCases = [
          {
            name: 'malformed p (?p=0)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'nonnumeric p (?p=abc)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=abc',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'malformed Bilibili URL/path',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/read/cv123',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'BVID/part mismatch (video is P1, url is P2)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'BVID/part mismatch (video is P2, url is P1)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'BVID mismatch (different BVID)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV2yy411c7mE',
              fromMs: 45000,
              toMs: 90000,
            }),
          },
          {
            name: 'invalid/negative fromMs (-500)',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD',
              fromMs: -500,
              toMs: 30000,
            }),
          },
          {
            name: 'invalid/NaN fromMs',
            ref: makeReference({
              video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
              url: 'https://www.bilibili.com/video/BV1xx411c7mD',
              fromMs: Number.NaN,
              toMs: 30000,
            }),
          },
        ];

        for (const { name, ref } of invalidBiliCases) {
          it(`sidepanel current context: neither seeks nor opens tab for ${name}`, () => {
            const onSeek = vi.fn();
            const tabsCreate = vi.fn();
            vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

            let renderer!: ReactTestRenderer;
            act(() => {
              renderer = create(
                <ReferenceList
                  references={[ref]}
                  currentVideo={activeBiliP1}
                  onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: activeBiliP1, onSeek })}
                />,
              );
            });

            const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
            act(() => {
              chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
            });

            expect(onSeek).not.toHaveBeenCalled();
            expect(tabsCreate).not.toHaveBeenCalled();
          });

          it(`workspace no-current context: neither seeks nor opens tab for ${name}`, () => {
            const onSeek = vi.fn();
            const tabsCreate = vi.fn();
            vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

            let renderer!: ReactTestRenderer;
            act(() => {
              renderer = create(
                <ReferenceList
                  references={[ref]}
                  currentVideo={null}
                  onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: null, onSeek })}
                />,
              );
            });

            const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
            act(() => {
              chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
            });

            expect(onSeek).not.toHaveBeenCalled();
            expect(tabsCreate).not.toHaveBeenCalled();
          });
        }

        it('legacy no-video Bilibili reference still opens raw URL in workspace/no-current context', () => {
          const onSeek = vi.fn();
          const tabsCreate = vi.fn();
          vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

          const legacyBiliRef = makeReference({
            video: undefined,
            sourceId: 'other-source-id',
            url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
            fromMs: 45000,
            toMs: 90000,
          });

          let renderer!: ReactTestRenderer;
          act(() => {
            renderer = create(
              <ReferenceList
                references={[legacyBiliRef]}
                currentVideo={null}
                onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: null, onSeek })}
              />,
            );
          });

          const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
          act(() => {
            chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
          });

          expect(onSeek).not.toHaveBeenCalled();
          expect(tabsCreate).toHaveBeenCalledWith({
            url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
          });
        });

        it('non-Bili reference (YouTube) still opens raw URL in workspace/no-current context', () => {
          const onSeek = vi.fn();
          const tabsCreate = vi.fn();
          vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

          const ytRef = makeReference({
            video: { tid: 'youtube', vid: 'yt-123' },
            url: 'https://www.youtube.com/watch?v=yt-123',
            fromMs: 45000,
            toMs: 90000,
          });

          let renderer!: ReactTestRenderer;
          act(() => {
            renderer = create(
              <ReferenceList
                references={[ytRef]}
                currentVideo={null}
                onReferenceTime={(r) => handleReferenceTimeAction(r, { currentVideo: null, onSeek })}
              />,
            );
          });

          const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
          act(() => {
            chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
          });

          expect(onSeek).not.toHaveBeenCalled();
          expect(tabsCreate).toHaveBeenCalledWith({
            url: 'https://www.youtube.com/watch?v=yt-123',
          });
        });
      });
    });

    describe('skin styling classes', () => {
      it('renders default blue styling when skin is default or omitted', () => {
        const ref = makeReference({ fromMs: 10000, toMs: 20000 });
        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(<ReferenceList references={[ref]} />);
        });
        const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
        expect(chip.props.className).toContain('text-blue-700');
        expect(chip.props.className).toContain('bg-blue-50/90');
      });

      it('renders exlibris copper styling when skin="exlibris"', () => {
        const ref = makeReference({ fromMs: 10000, toMs: 20000 });
        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(<ReferenceList references={[ref]} skin="exlibris" />);
        });
        const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
        expect(chip.props.className).toContain('h-[22px]');
        expect(chip.props.className).toContain('bg-accent-soft');
        expect(chip.props.className).toContain('text-accent-text');
      });

      it('applies inset 2px cue-bar shadow to current video reference row and leaves others without shadow', () => {
        const activeVideo: VideoInfo = {
          tid: 'youtube',
          vid: 'vid-123',
          url: 'https://www.youtube.com/watch?v=vid-123',
          title: 'Current Active Video',
          durationMs: 300000,
        };
        const currentRef = makeReference({
          id: 'ref-current',
          sourceId: 'source:video:youtube:vid-123',
          url: 'https://www.youtube.com/watch?v=vid-123',
          fromMs: 65000,
          toMs: 125000,
        });
        const otherRef = makeReference({
          id: 'ref-other',
          sourceId: 'source:video:youtube:other-video',
          url: 'https://www.youtube.com/watch?v=other-video',
          fromMs: 40000,
          toMs: 80000,
        });

        let renderer!: ReactTestRenderer;
        act(() => {
          renderer = create(<ReferenceList references={[currentRef, otherRef]} currentVideo={activeVideo} />);
        });

        const items = renderer.root.findAllByProps({ 'data-testid': 'reference-item' });
        expect(items).toHaveLength(2);
        expect(items[0]!.props.style?.boxShadow).toBe('inset 2px 0 0 0 var(--vsub-cue-bar)');
        expect(items[1]!.props.style?.boxShadow).toBeUndefined();
      });
    });
  });
});
