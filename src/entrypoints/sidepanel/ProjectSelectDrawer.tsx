import { useEffect, useMemo, useRef, useState } from 'react';
import { videoKey as makeVideoKey, type VideoInfo, type VideoRef } from '@/core/transcript';
import { send, type BilibiliPartsInfo } from '@/core/messaging';
import type { VideoPart } from '@/capture/adapters/bilibili';
import { useProjects, type UseProjectsResult } from './useProjects';
import { useProjectSourceImport } from './useProjectSourceImport';
import {
  AlertCircleIcon,
  CheckIcon,
  DownloadIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from './icons';

export interface ProjectSelectDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  video: VideoInfo | VideoRef | null;
  projectState?: UseProjectsResult;
}

function isVideoInfo(video: VideoInfo | VideoRef | null): video is VideoInfo {
  if (!video) return false;
  return (
    'title' in video &&
    typeof video.title === 'string' &&
    video.title.trim().length > 0 &&
    'url' in video &&
    typeof video.url === 'string' &&
    video.url.trim().length > 0
  );
}

export function ProjectSelectDrawer({
  isOpen,
  onClose,
  video,
  projectState,
}: ProjectSelectDrawerProps) {
  const internalProjects = useProjects(video, { enabled: isOpen && !projectState, isOpen });
  const hook = projectState ?? internalProjects;

  const {
    projects,
    memberProjectIds,
    loadingProjects,
    actionLoadingProjectId,
    isCreating,
    error,
    clearError,
    addCurrentVideoToProject,
    createProjectAndAddCurrentVideo,
    addVideosToProject,
    createProjectAndAddVideos,
  } = hook;

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Bilibili Multi-P parts state record, scoped to videoKey
  const [partsRecord, setPartsRecord] = useState<{
    videoKey: string;
    info: BilibiliPartsInfo;
    selectedPartVids: Set<string>;
  } | null>(null);

  const stableVideo = useMemo<VideoRef | null>(
    () => (video ? { tid: video.tid, vid: video.vid } : null),
    [video?.tid, video?.vid],
  );
  const currentVideoKey = stableVideo ? makeVideoKey(stableVideo) : null;
  const currentVideoUrl = video && 'url' in video && typeof video.url === 'string' ? video.url : null;
  const isBilibiliCurrentVideo = Boolean(
    video &&
      video.tid === 'bilibili' &&
      currentVideoUrl &&
      currentVideoUrl.trim().length > 0,
  );

  const {
    importTarget,
    job: importJob,
    batchState,
    actionError: importActionError,
    prepareImportTarget,
    startImport,
    cancelImport,
    retryImport,
    clearImport,
  } = useProjectSourceImport({
    isOpen,
    videoKey: currentVideoKey,
  });


  // Generations & refs for stale guards
  const partsGenRef = useRef(0);
  const videoKeyRef = useRef<string | null>(currentVideoKey);
  const isOpenRef = useRef(isOpen);
  videoKeyRef.current = currentVideoKey;
  isOpenRef.current = isOpen;

  // Clear drawer transient states whenever video identity or isOpen changes
  useEffect(() => {
    setIsCreateOpen(false);
    setNewProjectName('');
    setNewProjectDesc('');
    setSearchQuery('');
    setSuccessMessage(null);
    setLocalError(null);
    clearError();
  }, [isOpen, currentVideoKey, clearError]);

  // Request Bilibili parts when drawer is open on a complete Bilibili video
  useEffect(() => {
    if (!isOpen || !isBilibiliCurrentVideo || !currentVideoUrl || !stableVideo || !currentVideoKey) {
      partsGenRef.current += 1;
      setPartsRecord(null);
      return;
    }

    const currentGen = ++partsGenRef.current;
    const targetKey = currentVideoKey;
    const targetVid = stableVideo.vid;
    const targetUrl = currentVideoUrl;

    let active = true;

    (async () => {
      try {
        const info = await send({
          type: 'GET_BILIBILI_PARTS',
          pageUrl: targetUrl,
        });

        if (
          !active ||
          !isOpenRef.current ||
          currentGen !== partsGenRef.current ||
          videoKeyRef.current !== targetKey
        ) {
          return;
        }

        if (info && Array.isArray(info.parts) && info.parts.length > 1) {
          // Default select exactly current P by comparing current video.vid to part video.vid
          const matching = info.parts.find((p: VideoPart) => p.video.vid === targetVid);
          const initialSelected = new Set<string>();
          if (matching) {
            initialSelected.add(matching.video.vid);
          } else if (info.parts[0]) {
            initialSelected.add(info.parts[0].video.vid);
          }

          setPartsRecord({
            videoKey: targetKey,
            info,
            selectedPartVids: initialSelected,
          });
        } else {
          setPartsRecord(null);
        }
      } catch {
        if (
          !active ||
          !isOpenRef.current ||
          currentGen !== partsGenRef.current ||
          videoKeyRef.current !== targetKey
        ) {
          return;
        }
        // On metadata fetch error, preserve normal current-video single flow rather than blocking drawer
        setPartsRecord(null);
      }
    })();

    return () => {
      active = false;
    };
  }, [isOpen, isBilibiliCurrentVideo, currentVideoKey, currentVideoUrl, stableVideo]);

  // Derive visible parts record synchronously scoped to the exact currentVideoKey
  const activeRecord = useMemo(() => {
    if (!currentVideoKey || !partsRecord || partsRecord.videoKey !== currentVideoKey) {
      return null;
    }
    return partsRecord;
  }, [currentVideoKey, partsRecord]);

  const partsInfo = activeRecord ? activeRecord.info : null;
  const selectedPartVids = useMemo(() => {
    return activeRecord ? activeRecord.selectedPartVids : new Set<string>();
  }, [activeRecord]);

  const hasMultiParts = Boolean(partsInfo && partsInfo.parts.length > 1);

  const selectedParts = useMemo(() => {
    if (!hasMultiParts || !partsInfo) return [];
    return partsInfo.parts.filter((p) => selectedPartVids.has(p.video.vid));
  }, [hasMultiParts, partsInfo, selectedPartVids]);

  const allSelected = Boolean(
    hasMultiParts &&
      partsInfo &&
      partsInfo.parts.length > 0 &&
      partsInfo.parts.every((p) => selectedPartVids.has(p.video.vid)),
  );

  const isDefaultCurrentOnly = useMemo(() => {
    if (!hasMultiParts) return true;
    if (selectedParts.length !== 1) return false;
    return Boolean(stableVideo && selectedParts[0]?.video.vid === stableVideo.vid);
  }, [hasMultiParts, selectedParts, stableVideo]);

  // Convert selected parts to full VideoInfo for batch mutation
  const selectedVideos = useMemo<VideoInfo[]>(() => {
    if (!hasMultiParts) {
      return isVideoInfo(video) ? [video] : [];
    }
    return selectedParts.map((part) => {
      const isCurrent = Boolean(stableVideo && part.video.vid === stableVideo.vid);
      const safeDuration =
        isCurrent && isVideoInfo(video) && Number.isFinite(video.durationMs) && video.durationMs >= 0
          ? video.durationMs
          : 0;
      return {
        tid: part.video.tid,
        vid: part.video.vid,
        title: part.title,
        url: part.url,
        durationMs: safeDuration,
      };
    });
  }, [hasMultiParts, selectedParts, video, stableVideo]);

  const togglePart = (vid: string) => {
    if (!currentVideoKey) return;
    setPartsRecord((prev) => {
      if (!prev || prev.videoKey !== currentVideoKey) return prev;
      const next = new Set(prev.selectedPartVids);
      if (next.has(vid)) {
        next.delete(vid);
      } else {
        next.add(vid);
      }
      return {
        ...prev,
        selectedPartVids: next,
      };
    });
  };

  const toggleSelectAll = () => {
    if (!currentVideoKey) return;
    setPartsRecord((prev) => {
      if (!prev || prev.videoKey !== currentVideoKey) return prev;
      const allSelectedNow =
        prev.info.parts.length > 0 &&
        prev.info.parts.every((p) => prev.selectedPartVids.has(p.video.vid));
      return {
        ...prev,
        selectedPartVids: allSelectedNow
          ? new Set()
          : new Set(prev.info.parts.map((p) => p.video.vid)),
      };
    });
  };

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return projects;
    const query = searchQuery.trim().toLowerCase();
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        (p.description && p.description.toLowerCase().includes(query)),
    );
  }, [projects, searchQuery]);

  const displayError = localError || error;

  const handleAddToProject = async (p: { id: string; name: string }) => {
    clearError();
    setLocalError(null);

    if (!isDefaultCurrentOnly && addVideosToProject) {
      const res = await addVideosToProject(p.id, selectedVideos);
      if (res.stale) return;
      if (res.failed.length > 0) {
        setLocalError(`${res.failed.length} 个分P加入失败`);
        if (res.succeeded.length > 0) {
          setSuccessMessage(`已加入 ${res.succeeded.length} 个分P（${res.failed.length} 个失败）`);
        }
      } else if (res.succeeded.length > 0) {
        setSuccessMessage(`已将 ${res.succeeded.length} 个分P加入「${p.name}」`);
      }
      if (res.succeeded.length > 0 && isBilibiliCurrentVideo && hasMultiParts) {
        void prepareImportTarget(p.id, p.name, res.succeeded);
      }
    } else {
      const ok = await addCurrentVideoToProject(p.id);
      if (ok) {
        setSuccessMessage(`已将视频加入「${p.name}」`);
        if (isBilibiliCurrentVideo && hasMultiParts && isVideoInfo(video)) {
          void prepareImportTarget(p.id, p.name, [video]);
        }
      }
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim() || isCreating || actionLoadingProjectId !== null) return;
    clearError();
    setLocalError(null);

    if (!isDefaultCurrentOnly && createProjectAndAddVideos) {
      const { project, result } = await createProjectAndAddVideos(
        newProjectName,
        newProjectDesc || undefined,
        selectedVideos,
      );
      if (result.stale) return;
      if (project) {
        setNewProjectName('');
        setNewProjectDesc('');
        setIsCreateOpen(false);
        if (result.failed.length > 0) {
          setLocalError(`${result.failed.length} 个分P加入失败`);
          setSuccessMessage(
            `已创建「${project.name}」并加入 ${result.succeeded.length} 个分P（${result.failed.length} 个失败）`,
          );
        } else {
          setSuccessMessage(`已创建「${project.name}」并加入 ${result.succeeded.length} 个分P`);
        }
        if (result.succeeded.length > 0 && isBilibiliCurrentVideo && hasMultiParts) {
          void prepareImportTarget(project.id, project.name, result.succeeded);
        }
      }
    } else {
      const created = await createProjectAndAddCurrentVideo(newProjectName, newProjectDesc);
      if (created) {
        setNewProjectName('');
        setNewProjectDesc('');
        setIsCreateOpen(false);
        setSuccessMessage(`已创建并加入项目「${created.name}」`);
        if (isBilibiliCurrentVideo && hasMultiParts && isVideoInfo(video)) {
          void prepareImportTarget(created.id, created.name, [video]);
        }
      }
    }
  };

  if (!isOpen) return null;

  const videoTitle = video && 'title' in video && video.title ? video.title : video?.vid;

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-panel text-fg-body">
      {/* Top Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 pb-2.5 pl-4 pr-2.5 pt-3.5">
        <div className="flex items-baseline gap-2">
          <h2 className="font-serif text-[16px] font-normal tracking-[0.02em] text-fg">
            <span>加入项目</span>
          </h2>
          <span className="font-mono text-[11px] tabular-nums text-fg-subtle">{projects.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={isCreating || actionLoadingProjectId !== null}
            onClick={() => {
              clearError();
              setLocalError(null);
              setIsCreateOpen((prev) => !prev);
            }}
            className={outlineButtonClass}
          >
            <PlusIcon className="h-3 w-3" />
            <span>新建项目</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[4px] p-1.5 text-fg-subtle transition hover:bg-accent-soft hover:text-fg"
            title="关闭"
            aria-label="关闭"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Target Video */}
      {video ? (
        <div className="mx-4 shrink-0 border-b border-subtle pb-3.5 pt-3">
          <div className="font-serif text-[10px] uppercase tracking-[0.22em] text-accent-label">Now Playing</div>
          <div
            className="mt-1.5 line-clamp-2 font-serif text-[13.5px] leading-normal tracking-[0.02em] text-fg"
            title={videoTitle}
          >
            {videoTitle}
          </div>

          <div
            data-testid="current-video-projects"
            className="mt-2 flex flex-wrap items-center gap-[5px]"
          >
            <span className="mr-0.5 text-[11.5px] text-fg-subtle">所属项目</span>
            {hook.loadingMemberships ||
            (hook.loadingProjects &&
              memberProjectIds.size > 0 &&
              Array.from(memberProjectIds).some((id) => !projects.some((p) => p.id === id))) ? (
              <span data-testid="video-projects-loading" className="text-[11.5px] text-fg-faint">
                项目加载中…
              </span>
            ) : memberProjectIds.size === 0 ? (
              <span data-testid="video-projects-unjoined" className="text-[11.5px] text-fg-faint">
                未加入项目
              </span>
            ) : (
              Array.from(memberProjectIds).map((id) => {
                const proj = projects.find((p) => p.id === id);
                const name = proj ? proj.name : '已移除项目';
                return (
                  <span
                    key={id}
                    data-testid="video-project-chip"
                    className="inline-flex h-5 max-w-[150px] items-center rounded-[3px] bg-accent-soft-hover px-[7px] text-[11.5px] text-accent-text"
                    title={name}
                  >
                    <span className="truncate">{name}</span>
                  </span>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div className="mx-4 mt-1 flex shrink-0 items-center gap-[7px] rounded-[4px] bg-[rgb(var(--vsub-warn-rgb)/0.08)] px-2.5 py-2 text-[12.5px] text-warn">
          <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
          <span>当前标签页未检测到视频，无法将视频加入项目</span>
        </div>
      )}

      {/* Part Selector - rendered ONLY after returned parts has length > 1 */}
      {hasMultiParts && partsInfo && (
        <div
          data-testid="bilibili-part-selector"
          className="mx-4 shrink-0 border-b border-subtle py-3"
        >
          <div className="flex items-baseline justify-between">
            <div className="flex items-baseline gap-2">
              <span className="text-[12.5px] font-semibold text-fg-muted">分P选择</span>
              <span
                data-testid="bilibili-parts-selection-count"
                className="font-mono text-[11px] tabular-nums text-accent-text"
              >
                已选 {selectedParts.length}/{partsInfo.parts.length}
              </span>
            </div>
            <button
              type="button"
              data-testid="bilibili-select-all-parts"
              onClick={toggleSelectAll}
              className="text-[12px] text-accent-text hover:underline"
            >
              {allSelected ? '取消全选' : '全选'}
            </button>
          </div>

          <div className="mt-2 max-h-36 space-y-px overflow-y-auto pr-1">
            {partsInfo.parts.map((part) => {
              const isChecked = selectedPartVids.has(part.video.vid);
              const isCurrent = Boolean(stableVideo && part.video.vid === stableVideo.vid);
              return (
                <label
                  key={part.video.vid}
                  className={`flex h-[30px] cursor-pointer items-center gap-[9px] rounded-[4px] px-2 transition ${
                    isChecked ? 'bg-accent-soft' : 'hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    data-testid={`bilibili-part-checkbox-${part.index}`}
                    checked={isChecked}
                    onChange={() => togglePart(part.video.vid)}
                    className="h-[13px] w-[13px] shrink-0 accent-accent"
                  />
                  <span className="w-[22px] shrink-0 font-mono text-[11px] text-fg-subtle">
                    P{part.index}
                  </span>
                  <span
                    className={`min-w-0 flex-1 truncate font-serif text-[12.5px] tracking-[0.02em] ${
                      isChecked ? 'text-fg' : 'text-fg-body'
                    }`}
                    title={part.title}
                  >
                    {part.title}
                  </span>
                  {isCurrent && (
                    <span className="shrink-0 text-[11px] text-accent-text">✦ 当前</span>
                  )}
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Error Banner */}
      {displayError && (
        <div
          role="alert"
          className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-2 rounded-[4px] bg-[rgb(var(--vsub-danger-rgb)/0.08)] py-[7px] pl-2.5 pr-1.5 text-[12.5px] text-danger"
        >
          <div className="flex min-w-0 items-center gap-[7px]">
            <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{displayError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              clearError();
              setLocalError(null);
            }}
            className="shrink-0 rounded-[4px] p-1 hover:bg-[rgb(var(--vsub-danger-rgb)/0.12)]"
            title="关闭提示"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Success Notification */}
      {successMessage && (
        <div
          role="status"
          className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-2 text-[12.5px] text-ok"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <CheckIcon className="h-3 w-3 shrink-0" />
            <span className="truncate">{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="shrink-0 rounded-[4px] p-1 text-fg-subtle hover:bg-accent-soft hover:text-fg"
            title="关闭提示"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Bilibili Multi-P Source Import Panel: observes the worker-owned job */}
      {Boolean(importTarget || importJob) && (
        <div
          data-testid="bilibili-batch-import-panel"
          className="mx-4 mt-3 shrink-0 rounded-[6px] border border-accent-soft bg-[rgb(var(--vsub-accent-rgb)/0.05)] px-3 py-[11px] text-[12.5px] text-fg-body"
        >
          {batchState.status === 'idle' && importTarget && (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate">
                已加入 {importTarget.sources.length} 个分P，可获取字幕并建立项目知识
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="start-batch-import-btn"
                  onClick={startImport}
                  className="inline-flex h-7 items-center gap-1 rounded-[4px] bg-accent px-2.5 text-[12px] font-medium text-accent-fg transition hover:bg-accent-hover"
                  title="导入所选分P的字幕与知识库"
                >
                  <DownloadIcon className="h-3 w-3" />
                  <span>导入字幕与知识库</span>
                </button>
                <button
                  type="button"
                  onClick={clearImport}
                  className="rounded-[4px] p-1 text-fg-subtle hover:bg-accent-soft hover:text-fg"
                  title="关闭提示"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}

          {batchState.status === 'running' && (
            <div>
              <div className="flex items-center justify-between gap-2.5">
                <RefreshIcon className="h-3.5 w-3.5 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
                <span
                  data-testid="batch-import-status-text"
                  className="min-w-0 flex-1 truncate"
                >
                  {batchState.cancelRequested
                    ? `正在取消 (${batchState.currentIndex}/${batchState.total})…`
                    : `正在导入 (${batchState.currentIndex}/${batchState.total})：${batchState.currentSourceTitle || '排队中…'}`}
                </span>
                <button
                  type="button"
                  data-testid="cancel-batch-import-btn"
                  disabled={batchState.cancelRequested}
                  onClick={cancelImport}
                  className={`${outlineButtonClass} h-6 text-[11.5px]`}
                >
                  取消
                </button>
              </div>
              <div className="mt-[9px] h-0.5 overflow-hidden rounded-[1px] bg-[rgb(var(--vsub-accent-rgb)/0.14)]">
                <div
                  className="h-full bg-accent transition-[width]"
                  style={{
                    width: `${batchState.total > 0 ? Math.min(100, Math.round((Math.max(0, batchState.currentIndex - 1) / batchState.total) * 100)) : 0}%`,
                  }}
                />
              </div>
              <p
                data-testid="batch-import-background-hint"
                className="mt-[7px] text-[11.5px] leading-relaxed text-fg-subtle"
              >
                导入在后台进行，关闭面板不会中断；可在工作区查看进度。
              </p>
            </div>
          )}

          {(batchState.status === 'completed' ||
            batchState.status === 'cancelled' ||
            batchState.status === 'interrupted') && (
            <div>
              <div className="flex items-center justify-between gap-2.5">
                {batchState.status === 'completed' && batchState.failureCount === 0 ? (
                  <CheckIcon className="h-3.5 w-3.5 shrink-0 text-ok" />
                ) : (
                  <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-warn" />
                )}
                <div className="min-w-0 flex-1 truncate">
                  {batchState.status === 'completed' && (
                    <span data-testid="batch-import-result-summary">
                      {batchState.failureCount === 0
                        ? `导入完成：全部 ${batchState.successCount} 个分P已导入知识库`
                        : `导入完成：成功 ${batchState.successCount} 个，失败 ${batchState.failureCount} 个`}
                    </span>
                  )}
                  {batchState.status === 'cancelled' && (
                    <span data-testid="batch-import-cancelled-summary">
                      {batchState.successCount > 0
                        ? `已取消导入（已完成 ${batchState.successCount} 个）`
                        : '已取消导入'}
                    </span>
                  )}
                  {batchState.status === 'interrupted' && (
                    <span data-testid="batch-import-interrupted-summary" className="text-warn">
                      导入被中断（已完成 {batchState.successCount}/{batchState.total}）
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {batchState.retryableCount > 0 && (
                    <button
                      type="button"
                      data-testid="retry-batch-import-btn"
                      onClick={retryImport}
                      className={`${outlineButtonClass} h-6 text-[11.5px]`}
                    >
                      {batchState.status === 'interrupted'
                        ? '继续导入'
                        : `重试未完成的 ${batchState.retryableCount} 个`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={clearImport}
                    className="rounded-[4px] p-1 text-fg-subtle hover:bg-accent-soft hover:text-fg"
                    title="关闭提示"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </div>
              </div>
              {batchState.results.some((r) => r.status === 'failed') && (
                <ul className="mt-1.5 max-h-20 space-y-0.5 overflow-y-auto pl-6 text-[11.5px] leading-relaxed text-danger">
                  {batchState.results
                    .filter((r) => r.status === 'failed')
                    .map((r) => (
                      <li
                        key={r.sourceId}
                        data-testid={`batch-import-failed-item-${r.sourceId}`}
                        className="truncate"
                        title={r.error}
                      >
                        {r.title}：{r.error || r.reason}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}

          {importActionError && (
            <p
              data-testid="batch-import-action-error"
              className="mt-1.5 text-[11.5px] text-danger"
            >
              {importActionError}
            </p>
          )}
        </div>
      )}

      {/* Inline Create Form */}
      {isCreateOpen && (
        <div className="mx-4 mt-3 shrink-0 rounded-[6px] border border-accent-soft p-3">
          <form onSubmit={handleCreateProject} className="space-y-2">
            <div className="text-[12.5px] text-fg-muted">
              {!isDefaultCurrentOnly ? '新建项目并加入所选 P' : '新建项目并加入当前视频'}
            </div>
            <input
              type="text"
              autoFocus
              placeholder="项目名称（例如：机器学习核心实战）"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              disabled={isCreating}
              className={inputClass}
            />
            <input
              type="text"
              placeholder="项目描述（选填）"
              value={newProjectDesc}
              onChange={(e) => setNewProjectDesc(e.target.value)}
              disabled={isCreating}
              className={inputClass}
            />
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  setIsCreateOpen(false);
                  setNewProjectName('');
                  setNewProjectDesc('');
                  clearError();
                  setLocalError(null);
                }}
                disabled={isCreating}
                className="h-7 px-2 text-[12.5px] text-fg-muted transition hover:text-fg"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={
                  !newProjectName.trim() ||
                  isCreating ||
                  actionLoadingProjectId !== null ||
                  !video ||
                  (!isDefaultCurrentOnly && selectedVideos.length === 0)
                }
                className="inline-flex h-7 items-center gap-1 rounded-[4px] bg-accent px-3 text-[12.5px] font-medium text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isCreating ? (
                  <>
                    <RefreshIcon className="h-3 w-3 animate-spin motion-reduce:animate-none" />
                    <span>创建中…</span>
                  </>
                ) : (
                  <span>{!isDefaultCurrentOnly ? '创建并加入所选 P' : '创建并加入'}</span>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Filter / Search if multiple projects exist */}
      {projects.length > 2 && (
        <div className="relative mx-4 mt-3 flex shrink-0 items-center">
          <SearchIcon className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-fg-subtle" />
          <input
            type="text"
            placeholder="搜索项目…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={`${inputClass} pl-8 pr-7`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 text-fg-subtle hover:text-fg"
              title="清空搜索"
            >
              <XIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* Projects List */}
      <div className="min-h-0 flex-1 space-y-px overflow-y-auto px-1.5 pb-3 pt-2">
        {loadingProjects ? (
          <div className="flex flex-col items-center justify-center space-y-2 py-12 text-[12px] text-fg-subtle">
            <RefreshIcon className="h-4 w-4 animate-spin text-accent motion-reduce:animate-none" />
            <span>加载项目列表中…</span>
          </div>
        ) : projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-8 py-12 text-center">
            <span aria-hidden="true" className="h-[9px] w-[9px] rotate-45 border border-accent" />
            <p className="mt-3.5 font-serif text-[14px] tracking-[0.02em] text-fg">暂无项目</p>
            <p className="mt-1.5 text-[12px] leading-relaxed text-fg-subtle">
              新建项目即可将当前视频放入其中整理与学习
            </p>
            <button
              type="button"
              disabled={isCreating || actionLoadingProjectId !== null}
              onClick={() => setIsCreateOpen(true)}
              className={`${outlineButtonClass} mt-3.5`}
            >
              <PlusIcon className="h-3 w-3" />
              <span>新建第一个项目</span>
            </button>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="py-8 text-center text-[12px] text-fg-subtle">
            未找到名称匹配「{searchQuery}」的项目
          </div>
        ) : (
          filteredProjects.map((p) => {
            const isMember = memberProjectIds.has(p.id);
            const isActionLoading = actionLoadingProjectId === p.id;
            const showStaticMember = isMember && isDefaultCurrentOnly;

            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2.5 rounded-[4px] px-2.5 py-[9px] transition hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-serif text-[13.5px] tracking-[0.02em] text-fg">
                    {p.name}
                  </div>
                  {p.description && (
                    <div className="mt-0.5 truncate text-[11.5px] text-fg-subtle">{p.description}</div>
                  )}
                </div>

                <div className="shrink-0">
                  {showStaticMember ? (
                    <span className="inline-flex items-center gap-1 text-[12px] text-ok">
                      <CheckIcon className="h-3 w-3" />
                      <span>已加入</span>
                    </span>
                  ) : isActionLoading ? (
                    <span className="inline-flex items-center gap-[5px] text-[12px] text-accent-text">
                      <RefreshIcon className="h-3 w-3 animate-spin motion-reduce:animate-none" />
                      <span>加入中…</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={
                        !video ||
                        isCreating ||
                        actionLoadingProjectId != null ||
                        (!isDefaultCurrentOnly && selectedVideos.length === 0)
                      }
                      onClick={() => handleAddToProject(p)}
                      className={outlineButtonClass}
                      title={
                        !video
                          ? '当前无视频'
                          : !isDefaultCurrentOnly && selectedVideos.length === 0
                            ? '请选择至少一个分P'
                            : !isDefaultCurrentOnly
                              ? `将所选 ${selectedVideos.length} 个分P加入到 ${p.name}`
                              : `加入到 ${p.name}`
                      }
                    >
                      <PlusIcon className="h-3 w-3" />
                      <span>{!isDefaultCurrentOnly ? '加入所选 P' : '加入'}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

const outlineButtonClass =
  'inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[4px] border border-accent-soft px-[9px] text-[12px] text-fg-body transition hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-40';

const inputClass =
  'h-8 w-full rounded-[4px] border border-input bg-surface px-2.5 text-[12.5px] text-fg placeholder:text-fg-faint transition focus:border-[rgb(var(--vsub-accent-rgb)/0.6)] focus:outline-none focus:ring-[3px] focus:ring-[rgb(var(--vsub-accent-rgb)/0.12)] disabled:opacity-60';
