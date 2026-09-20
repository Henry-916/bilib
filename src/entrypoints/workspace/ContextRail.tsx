import React, { useMemo, useState } from 'react';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import type { Cue, Transcript } from '@/core/transcript';
import { formatTimestamp } from '@/core/transcript';
import { getReferenceNavigationUrl } from '@/entrypoints/sidepanel/ReferenceList';
import { StatusDot } from '@/ui/components/StatusDot';
import { SectionHeader } from '@/ui/components/SectionHeader';
import { ConfirmAction } from './ConfirmAction';
import { SourceKnowledgeStatusView } from './SourceKnowledge';
import { ProjectImportJobPanel } from './ProjectImportJobPanel';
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
  onToggleProjectScope?: (projectId: string, nextChecked: boolean) => Promise<void> | void;
  scopeActionError?: string | null;
  onUpdateProject?: (projectId: string, name: string, description: string) => Promise<boolean> | void;
  onDeleteProject?: (projectId: string) => Promise<void> | void;
  onRemoveSource?: (sourceId: string) => Promise<void> | void;
  selectedSourceId?: string | null;
  onSelectSource?: (sourceId: string) => void;
  onCreateProject?: () => void;
  projectActionError?: string | null;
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
  onToggleProjectScope,
  scopeActionError,
  onUpdateProject,
  onDeleteProject,
  onRemoveSource,
  selectedSourceId,
  onSelectSource,
  onCreateProject,
  projectActionError,
  collapsed = false,
  onToggleCollapse,
  activeSource = null,
  transcript = null,
  transcriptLoading = false,
  transcriptError = null,
  activeReferences = [],
  onBackToSources,
}: ContextRailProps) {
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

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

  const handleStartEdit = (project: Project) => {
    setEditingProjectId(project.id);
    setEditName(project.name);
    setEditDesc(project.description || '');
    setEditError(null);
  };

  const handleCancelEdit = () => {
    setEditingProjectId(null);
    setEditName('');
    setEditDesc('');
    setEditError(null);
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProjectId || !onUpdateProject || editPending) return;
    const trimmed = editName.trim();
    if (!trimmed) return;
    setEditPending(true);
    setEditError(null);
    try {
      const res = await onUpdateProject(editingProjectId, trimmed, editDesc.trim());
      if (res !== false) {
        setEditingProjectId(null);
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditPending(false);
    }
  };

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

  // Filtered cues based on transcript search query
  const cues = transcript?.cues ?? [];
  const trimmedSearch = transcriptSearchQuery.trim().toLowerCase();
  const searchMatchedCueIndices = useMemo(() => {
    if (!trimmedSearch) return [];
    return cues
      .map((c, i) => (c.content.toLowerCase().includes(trimmedSearch) ? i : -1))
      .filter((i) => i >= 0);
  }, [cues, trimmedSearch]);

  // Cited cue indices
  const citedCueIndices = useMemo(() => {
    return cues.map((c, i) => (isCueCited(c) ? i : -1)).filter((i) => i >= 0);
  }, [cues, citedRanges]);

  const totalDurationMs = useMemo(() => {
    if (cues.length === 0) return 0;
    const lastCue = cues[cues.length - 1];
    return lastCue ? Math.max(lastCue.toMs, 1) : 1;
  }, [cues]);

  if (collapsed) {
    return (
      <aside
        className="flex w-12 shrink-0 flex-col items-center border-l border-neutral-200/80 bg-neutral-50/50 py-3 dark:border-neutral-800 dark:bg-neutral-900/50"
        data-testid="context-rail"
        data-collapsed="true"
      >
        <div data-testid="context-rail-collapsed" className="flex flex-col items-center w-full space-y-3">
          {/* Toggle/Expand button */}
          <button
            type="button"
            data-testid="expand-context-rail-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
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
            className="relative flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
            title={`来源列表 (${safeSources.length})`}
            aria-label={`来源列表 (${safeSources.length})`}
          >
            <VideoIcon className="h-4 w-4" />
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-neutral-200 px-1 text-[9px] font-bold text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
              {safeSources.length}
            </span>
          </button>

          {/* 导入任务进行中指示 */}
          {importJob && (importJob.active || importJob.job) && (
            <button
              type="button"
              data-testid="rail-collapsed-import-btn"
              onClick={() => onToggleCollapse?.(false)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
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
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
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

    return (
      <aside
        className="relative flex w-80 shrink-0 flex-col overflow-hidden border-l border-neutral-200/80 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/50"
        data-testid="context-rail"
      >
        {/* View B Header */}
        <div className="border-b border-neutral-200/80 px-4 py-3 dark:border-neutral-800 space-y-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              data-testid="return-to-sources-btn"
              onClick={onBackToSources}
              className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            >
              <ChevronLeftIcon className="h-3.5 w-3.5" />
              <span>返回来源列表</span>
            </button>
            {onToggleCollapse && (
              <button
                type="button"
                data-testid="collapse-context-rail-btn"
                onClick={() => onToggleCollapse(true)}
                className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                title="折叠右栏"
                aria-label="折叠右栏"
              >
                <ChevronRightIcon className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex items-start justify-between gap-2">
            <h3 className="truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100" title={activeSource.title}>
              {activeSource.title || '未知来源'}
            </h3>
            <div className="flex shrink-0 items-center gap-1">
              {activeSource.url && (
                <a
                  href={activeSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="detail-open-in-site"
                  className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                  title="在原站打开"
                  aria-label="在原站打开"
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                data-testid="source-detail-menu-btn"
                className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                title="更多操作"
                aria-label="更多操作"
              >
                ⋯
              </button>
            </div>
          </div>

          {/* Meta Info Row: StatusDot + 时长 + 行数 (No slice mention!) */}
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
              <div className="flex items-center gap-2 text-[11px] text-neutral-400 dark:text-neutral-500" data-testid="source-detail-meta">
                <StatusDot status={detailStatusValue} size="sm" showLabel testId="source-detail-status-dot" />
                <span>·</span>
                <span>{formatTimestamp(totalDurationMs)}</span>
                <span>·</span>
                <span>{totalLines} 行</span>
              </div>
            );
          })()}

          {/* Search Transcript Input Box */}
          <div className="relative">
            <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-neutral-400" />
            <input
              type="text"
              data-testid="transcript-search-input"
              value={transcriptSearchQuery}
              onChange={(e) => {
                setTranscriptSearchQuery(e.target.value);
                setActiveHitIndex(0);
              }}
              placeholder="在逐字稿中搜索"
              className="w-full rounded-md border border-neutral-200 bg-white py-1.5 pl-8 pr-7 text-xs text-neutral-800 placeholder:text-neutral-400 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
            />
            {transcriptSearchQuery && (
              <button
                type="button"
                data-testid="transcript-search-clear-btn"
                onClick={() => setTranscriptSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Hit Navigation Bar */}
          {hitCount > 0 && (
            <div
              className="flex items-center justify-between rounded-lg bg-blue-50/80 px-2.5 py-1 text-xs text-blue-700 dark:bg-blue-950/40 dark:text-blue-300"
              data-testid="hit-navigation-bar"
            >
              <span>本次回答引用了本来源 {hitCount} 段</span>
              <div className="flex items-center gap-1 font-mono">
                <button
                  type="button"
                  data-testid="hit-nav-prev-btn"
                  onClick={() => handleHitNav(activeHitIndex > 0 ? activeHitIndex - 1 : hitCount - 1)}
                  className="rounded px-1 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                  aria-label="上一处命中"
                >
                  ‹
                </button>
                <span data-testid="hit-nav-count">
                  {activeHitIndex + 1} / {hitCount}
                </span>
                <button
                  type="button"
                  data-testid="hit-nav-next-btn"
                  onClick={() => handleHitNav(activeHitIndex < hitCount - 1 ? activeHitIndex + 1 : 0)}
                  className="rounded px-1 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                  aria-label="下一处命中"
                >
                  ›
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Transcript Content Area + 9px Scale Rail on the Right */}
        <div className="relative flex flex-1 min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto p-3 pr-4 space-y-1" data-testid="reading-transcript-panel">
            {transcriptLoading ? (
              <div data-testid="reading-transcript-loading" className="flex items-center justify-center gap-2 py-12 text-xs text-neutral-500">
                <RefreshIcon className="h-4 w-4 animate-spin" />
                <span>正在加载逐字稿…</span>
              </div>
            ) : transcriptError ? (
              <div
                role="alert"
                data-testid="reading-transcript-error"
                className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
              >
                <p className="font-medium">加载逐字稿失败</p>
                <p className="mt-1 break-words">{transcriptError}</p>
              </div>
            ) : !activeSource.video ? (
              <div
                data-testid="reading-transcript-empty"
                className="rounded-lg border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500"
              >
                该来源未关联视频信息，暂无逐字稿。
              </div>
            ) : cues.length === 0 ? (
              <div
                data-testid="reading-transcript-empty"
                className="rounded-lg border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500"
              >
                暂无逐字稿内容。可在侧边栏获取字幕或建立语音识别。
              </div>
            ) : (
              <div data-testid="reading-transcript-content" className="space-y-1">
                <div data-testid="reading-transcript-cues" className="space-y-1">
                  {cues.map((cue, idx) => {
                    const cited = isCueCited(cue);
                    const prevCue = idx > 0 ? cues[idx - 1] : null;
                    const prevCited = prevCue ? isCueCited(prevCue) : false;
                    const isSearchMatch = searchMatchedCueIndices.includes(idx);

                    // If searching, hide non-matches (or highlight match)
                    if (trimmedSearch && !isSearchMatch) {
                      return null;
                    }

                    // Gap separator between non-continuous citations
                    let gapElement = null;
                    if (!trimmedSearch && cited && prevCue && !prevCited) {
                      // Find how many cues between last cited and this cited
                      let unreferencedCount = 0;
                      for (let j = idx - 1; j >= 0; j--) {
                        if (!isCueCited(cues[j]!)) {
                          unreferencedCount++;
                        } else {
                          break;
                        }
                      }
                      if (unreferencedCount > 0 && idx > 0) {
                        gapElement = (
                          <div
                            key={`gap-${idx}`}
                            data-testid={`transcript-gap-${idx}`}
                            className="my-2 flex items-center justify-center border-y border-neutral-100 py-1 text-[10px] text-neutral-400 dark:border-neutral-800"
                          >
                            <span>中间 {unreferencedCount} 行未被引用</span>
                          </div>
                        );
                      }
                    }

                    const cueUrl = getCueUrl(cue);

                    return (
                      <React.Fragment key={cue.idx ?? idx}>
                        {gapElement}
                        <a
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
                          className={`group flex items-start gap-2 rounded-md p-1.5 text-left text-xs transition-colors focus:ring-1 focus:ring-blue-500 outline-none ${
                            cited
                              ? 'bg-blue-50/80 text-blue-900 dark:bg-blue-950/50 dark:text-blue-200'
                              : 'hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-300'
                          }`}
                        >
                          <span className="shrink-0 font-mono text-[10px] text-neutral-400 group-hover:text-blue-600 dark:text-neutral-500 dark:group-hover:text-blue-400 pt-0.5">
                            {formatTimestamp(cue.fromMs)}
                          </span>
                          <span className="flex-1 break-words leading-relaxed">{cue.content}</span>
                        </a>
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right Edge 9px Hit Scale Rail */}
          <div
            data-testid="hit-scale-rail"
            className="absolute right-0 top-0 bottom-0 w-[9px] border-l border-neutral-200/40 bg-neutral-100/50 dark:border-neutral-800 dark:bg-neutral-900/50 pointer-events-none"
          >
            {totalDurationMs > 0 &&
              citedRanges.map((range, idx) => {
                const topPct = (range.fromMs / totalDurationMs) * 100;
                const heightPct = Math.max(((range.toMs - range.fromMs) / totalDurationMs) * 100, 1.5);
                return (
                  <div
                    key={idx}
                    data-testid={`hit-scale-marker-${idx}`}
                    className="absolute left-0 right-0 rounded-xs bg-blue-500/80 dark:bg-blue-400/80"
                    style={{
                      top: `${Math.min(topPct, 98)}%`,
                      height: `max(6px, ${heightPct}%)`,
                    }}
                  />
                );
              })}
          </div>
        </div>
      </aside>
    );
  }

  // View A: Sources List (Default)
  const isMultiProject = safeProjects.length > 1;

  return (
    <aside
      className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-neutral-200/80 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/50"
      data-testid="context-rail"
    >
      {/* Rail Header: 来源 + 计数角标 + ⚙ 项目设置 + 折叠按钮 */}
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-4 py-3 dark:border-neutral-800">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-neutral-800 dark:text-neutral-200" data-testid="context-rail-title">
            来源
          </span>
          <span
            className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
            data-testid="context-rail-count"
          >
            {safeSources.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {focusedProject && (
            <button
              type="button"
              data-testid="rail-project-settings-btn"
              onClick={() => handleStartEdit(focusedProject)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-neutral-600 transition hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-800"
              title="项目设置"
              aria-label="项目设置"
            >
              <SettingsIcon className="h-3.5 w-3.5" />
              <span>项目设置</span>
            </button>
          )}
          {onCreateProject && (
            <button
              type="button"
              data-testid="rail-create-project-btn"
              onClick={onCreateProject}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-neutral-600 transition hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-800"
              title="新建知识库项目"
              aria-label="新建知识库项目"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>新建项目</span>
            </button>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              data-testid="collapse-context-rail-btn"
              onClick={() => onToggleCollapse(true)}
              className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="折叠右栏"
              aria-label="折叠右栏"
            >
              <ChevronRightIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Legacy hidden header testid for backward compatibility */}
      <div data-testid="context-rail-header" className="sr-only" aria-hidden="true" />

      {/* Scope Action Error */}
      {scopeActionError && (
        <div
          role="alert"
          data-testid="scope-action-error"
          className="mx-3 mt-2 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
          <span>{scopeActionError}</span>
        </div>
      )}

      {/* In-flight Import Job Panel */}
      {importJob && (importJob.active || importJob.job) && (
        <div className="border-b border-neutral-200/60 p-3 dark:border-neutral-800/60">
          <ProjectImportJobPanel
            job={importJob.job}
            busy={importJob.busy}
            actionError={importJob.actionError}
            onCancel={() => void importJob.cancel()}
            onRetry={() => void importJob.retry()}
          />
        </div>
      )}

      {/* Scrollable Sources List */}
      <div className="flex-1 min-h-0 space-y-3 overflow-y-auto p-3">
        {/* Project Edit Form (when triggered via 项目设置) */}
        {editingProjectId && focusedProject && editingProjectId === focusedProject.id && (
          <form
            data-testid="edit-project-form"
            className="mb-2 space-y-2 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
            onSubmit={(e) => void handleSubmitEdit(e)}
          >
            <div>
              <label htmlFor={`edit-project-name-${focusedProject.id}`} className="sr-only">
                项目名称
              </label>
              <input
                type="text"
                id={`edit-project-name-${focusedProject.id}`}
                name={`edit-project-name-${focusedProject.id}`}
                aria-label="项目名称"
                data-testid="edit-project-form-name"
                placeholder="项目名称"
                value={editName}
                disabled={editPending}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
              />
            </div>
            <div>
              <label htmlFor={`edit-project-description-${focusedProject.id}`} className="sr-only">
                项目描述（选填）
              </label>
              <input
                type="text"
                id={`edit-project-description-${focusedProject.id}`}
                name={`edit-project-description-${focusedProject.id}`}
                aria-label="项目描述（选填）"
                data-testid="edit-project-form-description"
                placeholder="项目描述（选填）"
                value={editDesc}
                disabled={editPending}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
              />
            </div>
            {editError && (
              <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
                {editError}
              </p>
            )}
            <div className="flex items-center justify-end gap-1.5 pt-1">
              <button
                type="button"
                onClick={handleCancelEdit}
                disabled={editPending}
                className="rounded px-2 py-0.5 text-xs text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                取消
              </button>
              <button
                type="submit"
                data-testid="edit-project-form-submit"
                disabled={editPending || !editName.trim()}
                className="rounded bg-blue-600 px-2.5 py-0.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
              >
                {editPending ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        )}

        {/* Project Edit & Delete Actions (for compatibility with lifecycle and tests) */}
        {focusedProject && !editingProjectId && (
          <div className="flex items-center justify-between border-b border-neutral-200/60 pb-1.5 text-xs text-neutral-500 dark:border-neutral-800/60 dark:text-neutral-400">
            <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
              {focusedProject.name}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="edit-project-btn"
                onClick={() => handleStartEdit(focusedProject)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-neutral-200/60 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                title="编辑项目信息"
              >
                <SettingsIcon className="h-3 w-3" />
                <span>编辑</span>
              </button>
              {onDeleteProject && (
                <ConfirmAction
                  testId="delete-project-btn"
                  label="删除"
                  message={`删除项目「${focusedProject.name}」？关联数据将被清除。`}
                  confirmLabel="确认删除"
                  onConfirm={() => onDeleteProject(focusedProject.id)}
                  className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-red-50 hover:text-red-600 dark:text-neutral-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                />
              )}
            </div>
          </div>
        )}

        {/* Project Sources Section */}
        <div className="space-y-2" data-testid="project-sources-section">
          {/* Multi-project grouping title if more than one project */}
          {isMultiProject && focusedProject && (
            <div className="text-[11px] font-normal text-neutral-400 dark:text-neutral-500">
              {focusedProject.name}
            </div>
          )}

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <VideoIcon className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
              <span className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                关联来源视频
              </span>
              <span className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                {safeSources.length}
              </span>
            </div>
            <button
              type="button"
              onClick={onRefreshSources}
              disabled={loadingSources}
              className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="刷新来源列表"
              aria-label="刷新来源列表"
            >
              <RefreshIcon className={`h-3 w-3 ${loadingSources ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {sourcesError && (
            <div
              role="alert"
              className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
            >
              <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
              <span className="break-words">{sourcesError}</span>
            </div>
          )}

          {loadingSources && safeSources.length === 0 ? (
            <div className="py-4 text-center text-xs text-neutral-400 dark:text-neutral-500">
              正在读取该项目的知识来源…
            </div>
          ) : safeSources.length === 0 ? (
            <div className="rounded-lg border border-dashed border-neutral-200 p-3 text-center text-[11px] text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
              暂无关联来源视频
            </div>
          ) : (
            <div className="space-y-1.5">
              {safeSources.map((source) => {
                const isSourceActive = selectedSourceId === source.id;
                const sourceStatus = knowledge?.state?.byId[source.id];
                const statusValue = (() => {
                  if (!sourceStatus) return 'unready';
                  switch (sourceStatus.readiness) {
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
                  <div
                    key={source.id}
                    data-testid={`source-item-${source.id}`}
                    onClick={() => onSelectSource?.(source.id)}
                    className={`group relative flex flex-col gap-1 rounded-lg border p-2 transition cursor-pointer ${
                      isSourceActive
                        ? 'border-blue-400 bg-blue-50/50 dark:border-blue-700 dark:bg-blue-950/40'
                        : 'border-neutral-200/70 bg-white hover:border-neutral-300 dark:border-neutral-800 dark:bg-neutral-850 dark:hover:border-neutral-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <StatusDot status={statusValue} size="sm" testId={`source-status-dot-${source.id}`} />
                          {source.url ? (
                            <a
                              href={source.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid="source-url-link"
                              onClick={(e) => e.stopPropagation()}
                              className="truncate text-xs font-medium text-neutral-800 hover:text-blue-600 dark:text-neutral-200 dark:hover:text-blue-400"
                              title={source.title || source.url}
                            >
                              {source.title || source.url}
                            </a>
                          ) : (
                            <span
                              className="truncate text-xs font-medium text-neutral-800 dark:text-neutral-200"
                              title={source.title || '未知来源'}
                            >
                              {source.title || '未知来源'}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Action Links */}
                      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {source.url && (
                          <a
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`open-source-${source.id}`}
                            className="rounded p-1 text-neutral-400 hover:text-blue-600 dark:hover:text-blue-400"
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
                            className="rounded p-1 text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
                          />
                        )}
                      </div>
                    </div>

                    {/* Detailed Knowledge Status & Retry */}
                    <div className="pt-0.5">
                      <SourceKnowledgeStatusView
                        sourceId={source.id}
                        status={knowledge?.state?.byId[source.id]}
                        retryPending={knowledge?.pendingRetries.has(source.id)}
                        retryError={knowledge?.retryErrors[source.id]}
                        onRetry={() => void knowledge?.retry(source.id)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Rail Bottom: ＋ 导入来源 button */}
      <div className="border-t border-neutral-200/80 p-3 dark:border-neutral-800">
        <button
          type="button"
          data-testid="rail-import-source-btn"
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-neutral-300 py-1.5 text-xs font-medium text-neutral-600 hover:border-neutral-400 hover:bg-neutral-100/50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>＋ 导入来源</span>
        </button>
      </div>

      {/* Rail Footer / Legend */}
      <div className="border-t border-neutral-200/80 p-2.5 text-[11px] text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
        <div className="flex items-center justify-between">
          <span>● 已索引 · ◌ 未就绪</span>
          {projectActionError && (
            <span role="alert" className="text-red-500 dark:text-red-400">
              {projectActionError}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
