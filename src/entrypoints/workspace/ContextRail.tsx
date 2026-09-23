import React, { useMemo, useState } from 'react';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import type { Cue, Transcript, VideoInfo } from '@/core/transcript';
import { formatTimestamp } from '@/core/transcript';
import { getReferenceNavigationUrl } from '@/entrypoints/sidepanel/ReferenceList';
import { useTranslation } from '@/entrypoints/sidepanel/useTranslation';
import { StatusDot } from '@/ui/components/StatusDot';
import { SectionHeader } from '@/ui/components/SectionHeader';
import { ConfirmAction } from './ConfirmAction';
import { SourceKnowledgeStatusView } from './SourceKnowledge';
import { ProjectImportJobPanel } from './ProjectImportJobPanel';
import { TranscriptViewTabs } from './TranscriptViewTabs';
import { HitScaleRail } from './HitScaleRail';
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import type { useProjectImportJob } from './useProjectImportJob';
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  VideoIcon,
} from './icons';
import { EditIcon, SearchIcon, SettingsIcon, XIcon } from '@/entrypoints/sidepanel/icons';

export interface ContextRailProps {
  projects: Project[];
  loadingProjects?: boolean;
  selectedConversation: Conversation | null;
  focusedProjectId: string | null;
  onSelectFocusedProject: (projectId: string) => void;
  sources: Source[];
  loadingSources: boolean;
  sourcesError: string | null;
  onRefreshSources: () => void;
  knowledge: ReturnType<typeof useProjectKnowledgeStatus>;
  importJob: ReturnType<typeof useProjectImportJob>;
  isStreaming: boolean;
  onRemoveSource?: (sourceId: string) => Promise<void> | void;
  selectedSourceId?: string | null;
  onSelectSource?: (sourceId: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: (collapsed: boolean) => void;
  /** Phase 3 Detail View Props */
  activeSource?: Source | null;
  transcript?: Transcript | null;
  transcriptLoading?: boolean;
  transcriptError?: string | null;
  activeReferences?: MessageReference[];
  onBackToSources?: () => void;
}

export function ContextRail({
  projects,
  loadingProjects = false,
  selectedConversation,
  focusedProjectId,
  onSelectFocusedProject,
  sources,
  loadingSources,
  sourcesError,
  onRefreshSources,
  knowledge,
  importJob,
  isStreaming,
  onRemoveSource,
  selectedSourceId,
  onSelectSource,
  collapsed = false,
  onToggleCollapse,
  activeSource = null,
  transcript = null,
  transcriptLoading = false,
  transcriptError = null,
  activeReferences = [],
  onBackToSources,
}: ContextRailProps) {
  // Transcript search in detail view
  const [transcriptSearchQuery, setTranscriptSearchQuery] = useState('');
  // Hit navigation active index
  const [activeHitIndex, setActiveHitIndex] = useState(0);

  // Cue refs for focusing and scrolling on hit navigation
  const cueRefs = React.useRef<Map<number, HTMLAnchorElement>>(new Map());

  // Reset activeHitIndex and search query when active source changes
  const lastActiveSourceIdRef = React.useRef<string | null>(activeSource?.id ?? null);
  React.useEffect(() => {
    if (activeSource?.id !== lastActiveSourceIdRef.current) {
      lastActiveSourceIdRef.current = activeSource?.id ?? null;
      setActiveHitIndex(0);
      setTranscriptSearchQuery('');
    }
  }, [activeSource?.id]);

  const safeProjects = Array.isArray(projects) ? projects : [];
  const safeSources = Array.isArray(sources) ? sources : [];
  const activeProjectIds = Array.isArray(selectedConversation?.projectIds) ? selectedConversation.projectIds : [];
  const focusedProject = safeProjects.find((p) => p.id === focusedProjectId) ?? null;

  // Build merged cited ranges for activeSource
  const citedRanges = useMemo(() => {
    if (!activeSource) return [];
    const sourceRefs = activeReferences.filter((r) => {
      // Finite non-negative range validation
      if (
        typeof r.fromMs !== 'number' ||
        typeof r.toMs !== 'number' ||
        !Number.isFinite(r.fromMs) ||
        !Number.isFinite(r.toMs) ||
        r.fromMs < 0 ||
        r.toMs < r.fromMs
      ) {
        return false;
      }

      // 1. sourceId is authoritative
      if (typeof r.sourceId === 'string' && r.sourceId.length > 0) {
        if (r.sourceId !== activeSource.id) {
          return false;
        }
        // If reference ALSO carries video metadata, reject contradictory video identity
        if (activeSource.video && r.video) {
          if (r.video.tid !== activeSource.video.tid || r.video.vid !== activeSource.video.vid) {
            return false;
          }
        }
        return true;
      }

      // 2. Legacy video-identity fallback ONLY when sourceId is absent
      if (activeSource.video && r.video) {
        return r.video.tid === activeSource.video.tid && r.video.vid === activeSource.video.vid;
      }

      return false;
    });

    if (sourceRefs.length === 0) return [];
    const valid = sourceRefs.sort((a, b) => a.fromMs - b.fromMs);

    const merged: Array<{ fromMs: number; toMs: number }> = [];
    let cur = { fromMs: valid[0]!.fromMs, toMs: valid[0]!.toMs };
    for (let i = 1; i < valid.length; i++) {
      const next = valid[i]!;
      if (next.fromMs <= cur.toMs) {
        cur.toMs = Math.max(cur.toMs, next.toMs);
      } else {
        merged.push(cur);
        cur = { fromMs: next.fromMs, toMs: next.toMs };
      }
    }
    merged.push(cur);
    return merged;
  }, [activeSource, activeReferences]);

  // Clamp activeHitIndex when citedRanges changes
  React.useEffect(() => {
    setActiveHitIndex((prev) => {
      if (citedRanges.length === 0) return 0;
      return Math.min(prev, citedRanges.length - 1);
    });
  }, [citedRanges.length]);

  // Jump to active citation hit and focus/scroll corresponding cue
  const scrollToHit = React.useCallback((hitIdx: number) => {
    if (citedRanges.length === 0) return;
    const targetRange = citedRanges[hitIdx];
    if (!targetRange || !transcript?.cues) return;
    // Find the first cue that overlaps with this cited range
    const matchingCue = transcript.cues.find(
      (c) => c.fromMs < targetRange.toMs && c.toMs > targetRange.fromMs,
    );
    if (matchingCue) {
      const cueIndex = matchingCue.idx;
      const el = cueRefs.current.get(cueIndex);
      if (el) {
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (typeof el.focus === 'function') {
          el.focus();
        }
      }
    }
  }, [citedRanges, transcript?.cues]);

  const handleHitNav = (nextIdx: number) => {
    setActiveHitIndex(nextIdx);
    scrollToHit(nextIdx);
  };

  // Check if a cue overlaps any cited range
  const isCueCited = (cue: Cue): boolean => {
    return citedRanges.some((r) => cue.fromMs < r.toMs && cue.toMs > r.fromMs);
  };

  // Helper to build canonical external URL for cue
  const getCueUrl = (cue: Cue): string => {
    if (activeSource?.url) {
      if (activeSource.video?.tid === 'bilibili') {
        const dummyRef: MessageReference = {
          id: `cue:${cue.idx}`,
          kind: 'video',
          sourceId: activeSource.id,
          title: activeSource.title || '',
          url: activeSource.url,
          video: activeSource.video,
          fromMs: cue.fromMs,
          toMs: cue.toMs,
        };
        const navUrl = getReferenceNavigationUrl(dummyRef);
        if (navUrl) return navUrl;
      }
      try {
        const parsed = new URL(activeSource.url);
        parsed.searchParams.set('t', String(Math.floor(cue.fromMs / 1000)));
        return parsed.toString();
      } catch {
        return activeSource.url;
      }
    }
    return '#';
  };

  const cues = transcript?.cues ?? [];

  const totalDurationMs = useMemo(() => {
    if (cues.length === 0) return 0;
    const lastCue = cues[cues.length - 1];
    return lastCue ? Math.max(lastCue.toMs, 1) : 1;
  }, [cues]);

  const readingVideo: VideoInfo | null = useMemo(() => {
    if (!activeSource?.video || cues.length === 0) return null;
    return {
      tid: activeSource.video.tid,
      vid: activeSource.video.vid,
      url: activeSource.url ?? '',
      title: activeSource.title || '',
      durationMs: totalDurationMs,
    };
  }, [activeSource?.video, activeSource?.url, activeSource?.title, cues.length, totalDurationMs]);

  const translation = useTranslation(readingVideo, cues, {
    targetLang: 'zh-CN',
    sourceLang: transcript?.lang,
  });

  // Filtered cues based on transcript search query
  const trimmedSearch = transcriptSearchQuery.trim().toLowerCase();
  const searchMatchedCueIndices = useMemo(() => {
    if (!trimmedSearch) return [];
    return cues
      .map((c, i) => {
        const enMatch = c.content.toLowerCase().includes(trimmedSearch);
        const zh = translation.alignments[c.idx]?.translatedCue?.content;
        const zhMatch = zh ? zh.toLowerCase().includes(trimmedSearch) : false;
        return enMatch || zhMatch ? i : -1;
      })
      .filter((i) => i >= 0);
  }, [cues, trimmedSearch, translation.alignments]);

  // Cited cue indices
  const citedCueIndices = useMemo(() => {
    return cues.map((c, i) => (isCueCited(c) ? i : -1)).filter((i) => i >= 0);
  }, [cues, citedRanges]);

  if (collapsed) {
    return (
      <aside
        className="flex w-12 shrink-0 flex-col items-center bg-shelf py-3 select-none"
        data-testid="context-rail"
        data-collapsed="true"
      >
        <div data-testid="context-rail-collapsed" className="flex flex-col items-center w-full space-y-3">
          {/* Toggle/Expand button */}
          <button
            type="button"
            data-testid="expand-context-rail-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors border-0 bg-transparent cursor-pointer"
            title="展开右栏"
            aria-label="展开右栏"
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </button>

          {/* 来源数角标 */}
          <button
            type="button"
            data-testid="rail-collapsed-sources-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="relative flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors border-0 bg-transparent cursor-pointer"
            title={`来源列表 (${safeSources.length})`}
            aria-label={`来源列表 (${safeSources.length})`}
          >
            <VideoIcon className="h-4 w-4" />
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[rgb(var(--vsub-accent-rgb)/0.14)] px-1 font-mono text-[9px] font-bold text-accent-text">
              {safeSources.length}
            </span>
          </button>

          {/* 导入任务进行中指示 */}
          {importJob && (importJob.active || importJob.job) && (
            <button
              type="button"
              data-testid="rail-collapsed-import-btn"
              onClick={() => onToggleCollapse?.(false)}
              className="flex h-8 w-8 items-center justify-center rounded text-accent hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] transition-colors border-0 bg-transparent cursor-pointer"
              title={importJob.active ? '导入任务进行中' : '导入任务详情'}
              aria-label={importJob.active ? '导入任务进行中' : '导入任务详情'}
            >
              <RefreshIcon className={`h-4 w-4 ${importJob.active ? 'animate-spin' : ''}`} />
            </button>
          )}

          {/* 项目设置入口 */}
          <button
            type="button"
            data-testid="rail-collapsed-settings-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors border-0 bg-transparent cursor-pointer"
            title="项目设置"
            aria-label="项目设置"
          >
            <SettingsIcon className="h-4 w-4" />
          </button>
        </div>
      </aside>
    );
  }

  // View B: Source Detail Drill-in
  if (activeSource) {
    const totalLines = cues.length;
    const hitCount = citedRanges.length;
    const hasTranslation = Boolean(translation.translatedTranscript);
    const showEn = translation.viewMode === 'original' || translation.viewMode === 'bilingual' || !hasTranslation;
    const showZh = (translation.viewMode === 'translation' || translation.viewMode === 'bilingual') && hasTranslation;
    const activeRange = citedRanges[activeHitIndex];

    return (
      <aside
        className="relative flex w-[360px] w-80 shrink-0 flex-col overflow-hidden bg-rail select-none"
        data-testid="context-rail"
      >
        {/* View B Header */}
        <div className="p-[14px_16px_0_18px] shrink-0">
          <div className="flex items-center justify-between">
            <button
              type="button"
              data-testid="return-to-sources-btn"
              onClick={onBackToSources}
              className="inline-flex items-center gap-1 font-sans text-xs text-fg-muted hover:text-fg transition-colors border-0 bg-transparent cursor-pointer p-0"
            >
              <ChevronLeftIcon className="h-3.5 w-3.5" />
              <span>来源列表</span>
            </button>
            {onToggleCollapse && (
              <button
                type="button"
                data-testid="collapse-context-rail-btn"
                onClick={() => onToggleCollapse(true)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
                title="折叠右栏"
                aria-label="折叠右栏"
              >
                <ChevronRightIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-start justify-between gap-2 mt-3">
            <h2
              className="font-serif font-normal text-[16.5px] leading-[1.4] text-fg truncate m-0"
              lang="en"
              title={activeSource.title}
            >
              {activeSource.title || '未知来源'}
            </h2>
            {activeSource.url && (
              <div className="flex shrink-0">
                <a
                  href={activeSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="detail-open-in-site"
                  className="flex h-7 w-7 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors"
                  title="在原站打开"
                  aria-label="在原站打开"
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                </a>
              </div>
            )}
          </div>

          {/* Meta Info Row */}
          {(() => {
            const detailStatus = knowledge?.state?.byId[activeSource.id];
            const detailStatusValue = (() => {
              if (!detailStatus) return 'unready';
              switch (detailStatus.readiness) {
                case 'ready':
                  return 'ready';
                case 'indexing':
                  return 'indexing';
                case 'failed':
                  return 'failed';
                case 'pending':
                  return 'pending';
                case 'needs-source-content':
                  return 'needs-source-content';
                default:
                  return 'unready';
              }
            })();
            return (
              <div className="flex items-center gap-1.5 mt-1.5 font-sans text-[11.5px] text-fg-subtle" data-testid="source-detail-meta">
                <StatusDot status={detailStatusValue} size="sm" showLabel testId="source-detail-status-dot" />
                <span className="font-mono text-[10px] text-fg-faint">
                  · {formatTimestamp(totalDurationMs)} · {totalLines} 行
                </span>
              </div>
            );
          })()}

          {/* Transcript View Tabs (Original / Translated / Bilingual) */}
          <TranscriptViewTabs
            translation={translation}
            cuesCount={totalLines}
            sourceLang={transcript?.lang}
          />

          {/* Search Transcript Input Box */}
          <div className="relative mt-3 flex items-center gap-2 rounded border border-input bg-surface px-2.5 py-1.5">
            <span className="font-mono text-[11px] text-accent-label" aria-hidden="true">✦</span>
            <input
              type="search"
              data-testid="transcript-search-input"
              value={transcriptSearchQuery}
              onChange={(e) => {
                setTranscriptSearchQuery(e.target.value);
                setActiveHitIndex(0);
              }}
              placeholder={cues.length > 0 ? `在 ${cues.length.toLocaleString('en-US')} 行里找一句…` : '在逐字稿中搜索'}
              className="flex-1 min-w-0 border-0 bg-transparent p-0 font-sans text-[12.5px] text-fg placeholder:text-fg-subtle outline-none"
            />
            {transcriptSearchQuery && (
              <button
                type="button"
                data-testid="transcript-search-clear-btn"
                onClick={() => setTranscriptSearchQuery('')}
                className="text-fg-subtle hover:text-fg cursor-pointer border-0 bg-transparent p-0"
                title="清除搜索"
                aria-label="清除搜索"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Hit Navigation Bar */}
          {hitCount > 0 && (
            <div
              className="mt-2.5 flex items-center justify-between rounded bg-[rgb(var(--vsub-accent-rgb)/0.08)] px-2.5 py-1.5"
              data-testid="hit-navigation-bar"
            >
              <span className="font-sans text-xs text-accent-text">
                最近一次回答引用了这里 {hitCount} 段
              </span>
              <div className="flex items-center gap-0.5 font-mono">
                <button
                  type="button"
                  data-testid="hit-nav-prev-btn"
                  onClick={() => handleHitNav(activeHitIndex > 0 ? activeHitIndex - 1 : hitCount - 1)}
                  className="flex h-[22px] w-[22px] items-center justify-center rounded border-0 bg-transparent text-accent-text hover:bg-[rgb(var(--vsub-accent-rgb)/0.12)] cursor-pointer"
                  aria-label="上一处引用"
                >
                  ‹
                </button>
                <span data-testid="hit-nav-count" className="min-w-[34px] text-center text-[10.5px] text-accent-text">
                  {activeHitIndex + 1} / {hitCount}
                </span>
                <button
                  type="button"
                  data-testid="hit-nav-next-btn"
                  onClick={() => handleHitNav(activeHitIndex < hitCount - 1 ? activeHitIndex + 1 : 0)}
                  className="flex h-[22px] w-[22px] items-center justify-center rounded border-0 bg-transparent text-accent-text hover:bg-[rgb(var(--vsub-accent-rgb)/0.12)] cursor-pointer"
                  aria-label="下一处引用"
                >
                  ›
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Transcript Content Area + Hit Scale Rail on the Right */}
        <div className="relative flex flex-1 min-h-0 overflow-hidden">
          <div
            className="flex-1 min-h-0 overflow-y-auto p-[10px_28px_10px_10px]"
            data-testid="reading-transcript-panel"
          >
            {transcriptLoading ? (
              <div
                data-testid="reading-transcript-loading"
                className="flex items-center justify-center gap-2 py-12 font-sans text-xs text-fg-subtle"
              >
                <RefreshIcon className="h-4 w-4 animate-spin text-accent-label" />
                <span>正在加载逐字稿…</span>
              </div>
            ) : transcriptError ? (
              <div
                role="alert"
                data-testid="reading-transcript-error"
                className="rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] p-3 font-sans text-xs text-danger"
              >
                <p className="font-medium">加载逐字稿失败</p>
                <p className="mt-1 break-words">{transcriptError}</p>
              </div>
            ) : !activeSource.video ? (
              <div
                data-testid="reading-transcript-empty"
                className="rounded border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.18)] p-8 text-center font-sans text-xs text-fg-subtle"
              >
                该来源未关联视频信息，暂无逐字稿。
              </div>
            ) : cues.length === 0 ? (
              <div
                data-testid="reading-transcript-empty"
                className="rounded border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.18)] p-8 text-center font-sans text-xs text-fg-subtle"
              >
                暂无逐字稿内容。可在侧边栏获取字幕或建立语音识别。
              </div>
            ) : (
              <div data-testid="reading-transcript-content">
                <div data-testid="reading-transcript-cues" className="flex flex-col gap-[3px]">
                  {cues.map((cue, idx) => {
                    const cited = isCueCited(cue);
                    const isCurrentHit = Boolean(
                      activeRange && cue.fromMs < activeRange.toMs && cue.toMs > activeRange.fromMs,
                    );
                    const isSearchMatch = searchMatchedCueIndices.includes(idx);

                    // If searching, hide non-matches
                    if (trimmedSearch && !isSearchMatch) {
                      return null;
                    }

                    const cueUrl = getCueUrl(cue);
                    const translatedText = translation.alignments[cue.idx]?.translatedCue?.content;

                    const rowStyle: React.CSSProperties = isCurrentHit
                      ? {
                          background: 'rgb(var(--vsub-accent-rgb) / 0.14)',
                          borderColor: 'rgb(var(--vsub-accent-rgb) / 0.65)',
                          boxShadow: 'inset 2px 0 0 0 var(--vsub-cue-bar)',
                        }
                      : cited
                        ? {
                            background: 'rgb(var(--vsub-accent-rgb) / 0.08)',
                            borderColor: 'rgb(var(--vsub-accent-rgb) / 0.35)',
                          }
                        : {
                            background: 'transparent',
                            borderColor: 'transparent',
                          };

                    return (
                      <a
                        key={cue.idx ?? idx}
                        ref={(el) => {
                          if (el) {
                            cueRefs.current.set(cue.idx, el);
                          } else {
                            cueRefs.current.delete(cue.idx);
                          }
                        }}
                        href={cueUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        tabIndex={0}
                        data-testid={`reading-transcript-cue-${cue.idx ?? idx}`}
                        style={rowStyle}
                        className={`group flex items-start gap-2.5 rounded p-[8px_10px] border border-solid text-left transition-colors cursor-pointer outline-none focus:ring-1 focus:ring-accent ${
                          !cited ? 'hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]' : ''
                        }`}
                      >
                        <span
                          className="shrink-0 w-[52px] font-mono text-[9.5px] pt-[2px]"
                          style={{ color: cited ? 'var(--vsub-accent-text)' : 'var(--vsub-fg-faint)' }}
                        >
                          {cited ? '✦ ' : ''}{formatTimestamp(cue.fromMs)}
                        </span>
                        <span className="flex flex-1 min-w-0 flex-col gap-[3px]">
                          {showEn && (
                            <span
                              lang="en"
                              className="font-serif text-[13.5px] leading-[1.6]"
                              style={{ color: cited ? 'var(--vsub-fg)' : 'var(--vsub-fg-quiet)' }}
                            >
                              {cue.content}
                            </span>
                          )}
                          {showZh && translatedText && (
                            <span
                              className="font-serif text-[13px] leading-[1.65]"
                              style={{ color: cited ? 'var(--vsub-fg-quiet)' : 'var(--vsub-fg-subtle)' }}
                            >
                              {translatedText}
                            </span>
                          )}
                        </span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right Edge Hit Scale Rail */}
          <HitScaleRail
            citedRanges={citedRanges}
            totalDurationMs={totalDurationMs}
            activeHitIndex={activeHitIndex}
            onHitNav={handleHitNav}
          />
        </div>
      </aside>
    );
  }

  // View A: Sources List (Default)
  return (
    <aside
      className="flex w-[360px] shrink-0 flex-col overflow-hidden bg-rail select-none"
      data-testid="context-rail"
    >
        {/* Rail Header: SOURCES + 计数 + 项目名 + 刷新 + 折叠按钮 */}
        <div className="p-[16px_16px_0_18px] shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-baseline gap-2">
            <span
              className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label"
              data-testid="context-rail-title"
            >
              Sources
            </span>
            <span
              className="font-mono text-[10px] text-fg-subtle"
              data-testid="context-rail-count"
            >
              {safeSources.length}
            </span>
          </div>
          {onToggleCollapse && (
            <button
              type="button"
              data-testid="collapse-context-rail-btn"
              onClick={() => onToggleCollapse(true)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
              title="折叠右栏"
              aria-label="折叠右栏"
            >
              <ChevronRightIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between mt-1">
          <span className="font-sans text-[12.5px] text-fg-muted truncate">
            {focusedProject ? focusedProject.name : '项目来源'}
          </span>
          <button
            type="button"
            onClick={onRefreshSources}
            disabled={loadingSources}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer disabled:opacity-50"
            title="刷新来源列表"
            aria-label="刷新来源列表"
          >
            <RefreshIcon className={`h-3 w-3 ${loadingSources ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Legacy hidden header testid for backward compatibility */}
        <div data-testid="context-rail-header" className="sr-only" aria-hidden="true" />

        {/* In-flight Import Job Panel */}
        {importJob && (importJob.active || importJob.job) && (
          <div className="mt-2.5">
            <ProjectImportJobPanel
              job={importJob.job}
              busy={importJob.busy}
              actionError={importJob.actionError}
              onCancel={() => void importJob.cancel()}
              onRetry={() => void importJob.retry()}
            />
          </div>
        )}
      </div>

      {/* Scrollable Sources List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-[10px_10px_0_10px]" data-testid="project-sources-section">
        {sourcesError && (
          <div
            role="alert"
            className="mb-2 flex items-start gap-1.5 rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] p-2 text-xs text-danger"
          >
            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
            <span className="break-words">{sourcesError}</span>
          </div>
        )}

        {loadingSources && safeSources.length === 0 ? (
          <div className="py-4 text-center text-xs text-fg-subtle">
            正在读取该项目的知识来源…
          </div>
        ) : safeSources.length === 0 ? (
          <div className="rounded border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.2)] p-3 text-center text-[11px] text-fg-subtle">
            暂无关联来源视频
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {safeSources.map((source) => {
              const isSourceActive = selectedSourceId === source.id;
              const sourceStatus = knowledge?.state?.byId[source.id];
              const readiness = sourceStatus?.readiness;

              const dotInfo = (() => {
                switch (readiness) {
                  case 'ready':
                    return {
                      className: 'bg-ok',
                      title: '已索引',
                      text: '可检索',
                      textClass: 'text-fg-subtle',
                      action: null,
                    };
                  case 'indexing':
                    return {
                      className: 'border border-accent bg-[linear-gradient(90deg,var(--vsub-accent)_50%,transparent_50%)]',
                      title: '索引中',
                      text: '建立中…',
                      textClass: 'text-accent-text',
                      action: null,
                    };
                  case 'failed':
                    return {
                      className: 'bg-danger',
                      title: '失败',
                      text: '建立失败',
                      textClass: 'text-danger',
                      action: null,
                    };
                  case 'needs-source-content':
                    return {
                      className: 'border border-warn bg-transparent',
                      title: '未就绪',
                      text: '缺字幕',
                      textClass: 'text-warn',
                      action: null,
                    };
                  case 'pending':
                    return {
                      className: 'border border-[var(--vsub-fg-faint)] bg-transparent',
                      title: '未就绪',
                      text: '未建立',
                      textClass: 'text-fg-subtle',
                      action: null,
                    };
                  default:
                    return {
                      className: 'border border-[var(--vsub-fg-faint)] bg-transparent',
                      title: '未就绪',
                      text: '未建立',
                      textClass: 'text-fg-subtle',
                      action: null,
                    };
                }
              })();

              const refCount = activeReferences ? activeReferences.filter((r) => r.sourceId === source.id).length : 0;
              const sourceDurationMs = (source.video as { durationMs?: number } | undefined)?.durationMs ?? 0;

              return (
                <div
                  key={source.id}
                  data-testid={`source-item-${source.id}`}
                  onClick={() => onSelectSource?.(source.id)}
                  className={`group relative flex items-start gap-2.5 p-[9px_10px] rounded transition-colors cursor-pointer border ${
                    isSourceActive
                      ? 'bg-cue border-cue text-fg'
                      : 'border-transparent hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] text-fg-body'
                  }`}
                >
                  {/* Status dot */}
                  <span
                    aria-hidden="true"
                    data-testid={`source-status-dot-${source.id}`}
                    title={dotInfo.title}
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full box-border ${dotInfo.className}`}
                  />

                  {/* Content column */}
                  <div className="flex-1 min-w-0">
                    {source.url ? (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="source-url-link"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                        className="font-serif tracking-[0.02em] text-[13px] leading-[1.45] text-fg-body line-clamp-2 block hover:text-accent transition-colors"
                        title={source.title || source.url}
                      >
                        {source.title || source.url}
                      </a>
                    ) : (
                      <span
                        className="font-serif tracking-[0.02em] text-[13px] leading-[1.45] text-fg-body line-clamp-2 block"
                        title={source.title || '未知来源'}
                      >
                        {source.title || '未知来源'}
                      </span>
                    )}

                    <div className="flex items-center gap-1.5 mt-0.5 text-xs">
                      {sourceDurationMs > 0 && (
                        <>
                          <span className="font-mono text-[10px] text-fg-subtle">
                            {formatTimestamp(sourceDurationMs)}
                          </span>
                          <span className="font-mono text-[10px] text-fg-faint">·</span>
                        </>
                      )}
                      <span className={`font-sans text-[11.5px] ${dotInfo.textClass}`}>
                        {dotInfo.text}
                      </span>
                    </div>

                    <div className="mt-1">
                      <SourceKnowledgeStatusView
                        sourceId={source.id}
                        status={knowledge?.state?.byId[source.id]}
                        retryPending={knowledge?.pendingRetries.has(source.id)}
                        retryError={knowledge?.retryErrors[source.id]}
                        onRetry={() => void knowledge?.retry(source.id)}
                      />
                    </div>
                  </div>

                  {/* Right actions and citation count */}
                  <div className="flex shrink-0 items-center gap-1.5 mt-0.5" onClick={(e) => e.stopPropagation()}>
                    {refCount > 0 && (
                      <span
                        data-testid={`source-citation-count-${source.id}`}
                        className="font-mono text-[10px] text-accent-text shrink-0"
                        title={`最近一次回答引用了这里 ${refCount} 处`}
                      >
                        ✦{refCount}
                      </span>
                    )}
                    {source.url && (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`open-source-${source.id}`}
                        className="h-5 w-5 flex items-center justify-center rounded text-fg-subtle hover:text-fg transition-colors"
                        title="打开原视频"
                        aria-label="打开原视频"
                      >
                        <ExternalLinkIcon className="h-3 w-3" />
                      </a>
                    )}
                    {onRemoveSource && (
                      <ConfirmAction
                        testId={`remove-source-${source.id}`}
                        label="移除"
                        message="仅从当前项目移除；其他项目中的同一来源与知识不受影响。"
                        confirmLabel="确认移除"
                        onConfirm={() => onRemoveSource(source.id)}
                        className="text-[11px] text-fg-subtle hover:text-danger transition-colors bg-transparent border-0 p-0 cursor-pointer"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Rail Bottom: ＋ 导入来源 button */}
      <div className="p-[12px_16px_14px_16px] shrink-0">
        <button
          type="button"
          data-testid="rail-import-source-btn"
          className="w-full h-[34px] flex items-center justify-center gap-1.5 border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.26)] bg-transparent rounded text-fg-muted hover:text-fg hover:border-[rgb(var(--vsub-accent-rgb)/0.4)] text-[12.5px] font-sans transition-colors cursor-pointer"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>＋ 导入来源</span>
        </button>
        <div className="flex items-center gap-3 mt-2.5 text-[11px] text-fg-faint font-sans">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-ok shrink-0" />
            可检索
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full border border-accent bg-[linear-gradient(90deg,var(--vsub-accent)_50%,transparent_50%)] shrink-0" />
            建立中
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full border border-[var(--vsub-fg-faint)] bg-transparent shrink-0" />
            未建立
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-danger shrink-0" />
            失败
          </span>
        </div>
      </div>
    </aside>
  );
}
