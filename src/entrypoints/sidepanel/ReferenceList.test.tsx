import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import type { VideoInfo } from '@/core/transcript';
import {
  ReferenceList,
  dedupeReferences,
  formatReferenceRange,
  isCurrentVideoReference,
  normalizeUrlForComparison,
  openExternalUrl,
} from './ReferenceList';

function makeReference(overrides: Partial<MessageReference> = {}): MessageReference {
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
});
