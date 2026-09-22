import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import {
  CitationPill,
  extractCandidatePrefix,
  shortSourceLabel,
} from './CitationPill';

const testRef = (overrides: Partial<MessageReference> = {}): MessageReference => ({
  id: 'ref-1',
  kind: 'video',
  sourceId: 'source-1',
  title: 'P3 · 架构设计详解',
  url: 'https://example.com/video',
  fromMs: 0,
  toMs: 10000,
  ...overrides,
});

describe('extractCandidatePrefix', () => {
  it('extracts bracketed part markers like [P3]', () => {
    expect(extractCandidatePrefix('[P3] 核心解析')).toBe('P3');
    expect(extractCandidatePrefix('【P12】实战演练')).toBe('P12');
  });

  it('extracts leading part identifier like P3 or Part 1', () => {
    expect(extractCandidatePrefix('P3')).toBe('P3');
    expect(extractCandidatePrefix('P3 · 动态规划')).toBe('P3');
    expect(extractCandidatePrefix('P3: Architecture')).toBe('P3');
    expect(extractCandidatePrefix('P3 - 快速入门')).toBe('P3');
    expect(extractCandidatePrefix('Part 2 - 进阶')).toBe('Part 2');
  });

  it('splits on delimiters like ·, -, :, ：, |', () => {
    expect(extractCandidatePrefix('TypeScript 核心教程 · 第一讲')).toBe('TypeScript 核心教程');
    expect(extractCandidatePrefix('React 基础 - 组件生命周期')).toBe('React 基础');
    expect(extractCandidatePrefix('Vue3：响应式原理')).toBe('Vue3');
    expect(extractCandidatePrefix('Course | Chapter 1')).toBe('Course');
  });

  it('returns trimmed string for plain titles without delimiters', () => {
    expect(extractCandidatePrefix('全栈开发教程')).toBe('全栈开发教程');
    expect(extractCandidatePrefix('   ')).toBe('');
  });
});

describe('shortSourceLabel pure function', () => {
  it('extracts concise source prefix like P3 for single source', () => {
    const refs: MessageReference[] = [
      testRef({
        id: 'ref-1',
        chunkId: 'chunk-1',
        title: 'P3 · 架构设计详解',
        fromMs: 252000,
        toMs: 280000,
      }),
    ];

    const labelMap = shortSourceLabel(refs);
    expect(labelMap.get('ref-1')).toBe('P3');
    expect(labelMap.get('chunk-1')).toBe('P3');
  });

  it('keeps same short label for multiple chunks from the same source', () => {
    const refs: MessageReference[] = [
      testRef({
        id: 'ref-1',
        chunkId: 'chunk-1',
        title: 'P3 · 架构设计详解',
        fromMs: 60000,
      }),
      testRef({
        id: 'ref-2',
        chunkId: 'chunk-2',
        title: 'P3 · 架构设计详解',
        fromMs: 180000,
      }),
    ];

    const labelMap = shortSourceLabel(refs);
    expect(labelMap.get('ref-1')).toBe('P3');
    expect(labelMap.get('ref-2')).toBe('P3');
  });

  it('falls back to longer recognizable snippet when two different sources have conflicting short names', () => {
    const refs: MessageReference[] = [
      testRef({
        id: 'ref-a',
        chunkId: 'chunk-a',
        title: 'P3 · 基础篇',
        fromMs: 30000,
      }),
      testRef({
        id: 'ref-b',
        chunkId: 'chunk-b',
        title: 'P3 · 进阶篇',
        fromMs: 45000,
      }),
    ];

    const labelMap = shortSourceLabel(refs);
    // Both had candidate prefix 'P3', so conflict triggered fallback to distinct full titles
    expect(labelMap.get('ref-a')).toBe('P3 · 基础篇');
    expect(labelMap.get('ref-b')).toBe('P3 · 进阶篇');
  });

  it('handles distinct non-conflicting sources cleanly', () => {
    const refs: MessageReference[] = [
      testRef({
        id: 'ref-1',
        chunkId: 'chunk-1',
        title: 'P1 · 介绍',
      }),
      testRef({
        id: 'ref-2',
        chunkId: 'chunk-2',
        title: 'P2 · 实践',
      }),
    ];

    const labelMap = shortSourceLabel(refs);
    expect(labelMap.get('ref-1')).toBe('P1');
    expect(labelMap.get('ref-2')).toBe('P2');
  });

  it('handles empty or missing title gracefully', () => {
    const refs: MessageReference[] = [
      testRef({
        id: 'ref-empty',
        title: '',
      }),
    ];

    const labelMap = shortSourceLabel(refs);
    expect(labelMap.get('ref-empty')).toBe('来源');
  });
});

describe('CitationPill component', () => {
  it('renders {短来源名} · {mm:ss} format with citation-pill testid', () => {
    const ref: MessageReference = testRef({
      id: 'ref-1',
      chunkId: 'chunk-1',
      title: 'P3 · 深度学习',
      fromMs: 252000, // 04:12
      toMs: 270000,   // 04:30
    });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<CitationPill reference={ref} shortLabel="P3" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    expect(pill).toBeDefined();
    expect(pill.props.children).toBe('P3 · 04:12');
    expect(pill.props.title).toContain('P3 · 深度学习');
    expect(pill.props.title).toContain('04:12 - 04:30');
    // Default skin has rounded-full
    expect(pill.props.className).toContain('rounded-full');
  });

  it('renders exlibris skin classes when skin="exlibris"', () => {
    const ref: MessageReference = testRef({
      id: 'ref-exlibris',
      title: 'Ex Libris Ref',
      fromMs: 60000,
    });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<CitationPill reference={ref} skin="exlibris" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    expect(pill.props.className).toContain('h-[22px]');
    expect(pill.props.className).toContain('rounded-[3px]');
    expect(pill.props.className).toContain('font-mono');
  });

  it('renders short label only when fromMs is absent or invalid', () => {
    const ref: MessageReference = testRef({
      id: 'ref-doc',
      title: '系统设计指南',
      fromMs: -1,
      toMs: -1,
    });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<CitationPill reference={ref} shortLabel="设计指南" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    expect(pill.props.children).toBe('设计指南');
    expect(pill.props.title).toBe('系统设计指南');
  });

  it('invokes onClick callback when clicked', () => {
    const onClick = vi.fn();
    const ref: MessageReference = testRef({
      id: 'ref-1',
      title: 'P3',
      fromMs: 60000,
    });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<CitationPill reference={ref} onClick={onClick} />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    act(() => {
      pill.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('opens canonical URL when clicked without custom onClick', () => {
    const tabsCreate = vi.fn();
    vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

    const ref: MessageReference = testRef({
      id: 'ref-bili',
      title: 'Bilibili P2',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      fromMs: 82000,
      toMs: 120000,
      video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
    });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<CitationPill reference={ref} />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    act(() => {
      pill.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });

    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=82',
    });
  });
});
