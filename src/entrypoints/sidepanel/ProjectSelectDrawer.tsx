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
  FolderIcon,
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
    <div className="absolute inset-0 z-20 flex flex-col bg-white/95 backdrop-blur-sm dark:bg-neutral-900/95">
      {/* Top Header */}
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-3 py-2.5 dark:border-neutral-800">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800 dark:text-neutral-100">
          <FolderIcon className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
          <span>加入项目</span>
          <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-normal text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
            {projects.length}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isCreating || actionLoadingProjectId !== null}
            onClick={() => {
              clearError();
              setLocalError(null);
              setIsCreateOpen((prev) => !prev);
            }}
            className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <PlusIcon className="h-3 w-3" />
            <span>新建项目</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            title="关闭"
            aria-label="关闭"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Target Video Strip */}
      {video ? (
        <>
          <div className="flex items-center justify-between border-b border-neutral-100 bg-neutral-50/70 px-3 py-1.5 text-[11px] text-neutral-600 dark:border-neutral-800/60 dark:bg-neutral-800/40 dark:text-neutral-400">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-neutral-400">当前视频：</span>
              <span className="truncate font-medium text-neutral-700 dark:text-neutral-300" title={videoTitle}>
                {videoTitle}
              </span>
            </div>
            {memberProjectIds.size > 0 && (
              <span className="shrink-0 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                已加入 {memberProjectIds.size} 个项目
              </span>
            )}
          </div>

          <div
            data-testid="current-video-projects"
            className="flex flex-wrap items-center gap-1.5 border-b border-neutral-100 bg-neutral-50/50 px-3 py-1.5 text-xs text-neutral-600 dark:border-neutral-800/60 dark:bg-neutral-800/30 dark:text-neutral-400"
          >
            <span className="text-[11px] text-neutral-400 dark:text-neutral-500">所属项目:</span>
            {hook.loadingMemberships ||
            (hook.loadingProjects &&
              memberProjectIds.size > 0 &&
              Array.from(memberProjectIds).some((id) => !projects.some((p) => p.id === id))) ? (
              <span
                data-testid="video-projects-loading"
                className="text-[11px] text-neutral-400 dark:text-neutral-500"
              >
                项目加载中…
              </span>
            ) : memberProjectIds.size === 0 ? (
              <span
                data-testid="video-projects-unjoined"
                className="text-[11px] text-neutral-400 dark:text-neutral-500"
              >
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
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                    title={name}
                  >
                    <FolderIcon className="h-2.5 w-2.5 shrink-0 opacity-60" />
                    <span className="truncate max-w-[120px]">{name}</span>
                  </span>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div className="flex items-center gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
          <span>当前标签页未检测到视频，无法将视频加入项目</span>
        </div>
      )}

      {/* Part Selector - rendered ONLY after returned parts has length > 1 */}
      {hasMultiParts && partsInfo && (
        <div
          data-testid="bilibili-part-selector"
          className="border-b border-neutral-200/80 bg-neutral-50/70 p-2.5 dark:border-neutral-800 dark:bg-neutral-800/40"
        >
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-200">
              <span>分P选择</span>
              <span
                data-testid="bilibili-parts-selection-count"
                className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-950/60 dark:text-blue-300"
              >
                已选 {selectedParts.length}/{partsInfo.parts.length}
              </span>
            </div>
            <button
              type="button"
              data-testid="bilibili-select-all-parts"
              onClick={toggleSelectAll}
              className="text-[11px] font-medium text-blue-600 transition hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
            >
              {allSelected ? '取消全选' : '全选'}
            </button>
          </div>

          <div className="max-h-36 space-y-1 overflow-y-auto pr-1 text-xs">
            {partsInfo.parts.map((part) => {
              const isChecked = selectedPartVids.has(part.video.vid);
              const isCurrent = Boolean(stableVideo && part.video.vid === stableVideo.vid);
              return (
                <label
                  key={part.video.vid}
                  className={`group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 transition ${
                    isChecked
                      ? 'bg-blue-50/80 dark:bg-blue-950/50'
                      : 'hover:bg-neutral-100/70 dark:hover:bg-neutral-800/60'
                  }`}
                >
                  <input
                    type="checkbox"
                    data-testid={`bilibili-part-checkbox-${part.index}`}
                    checked={isChecked}
                    onChange={() => togglePart(part.video.vid)}
                    className="h-3.5 w-3.5 rounded border-neutral-300 text-blue-600 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800"
                  />
                  <span className="shrink-0 rounded bg-neutral-200/80 px-1 py-0.5 text-[10px] font-semibold text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300">
                    P{part.index}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate text-[11px] text-neutral-700 dark:text-neutral-200"
                    title={part.title}
                  >
                    {part.title}
                  </span>
                  {isCurrent && (
                    <span className="shrink-0 rounded bg-amber-50 px-1 py-0.5 text-[9px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                      当前
                    </span>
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
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-center gap-1.5 truncate">
            <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="truncate">{displayError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              clearError();
              setLocalError(null);
            }}
            className="shrink-0 rounded p-0.5 text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-900/50"
            title="关闭提示"
          >
            <XIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Success Notification */}
      {successMessage && (
        <div className="flex items-center justify-between border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <div className="flex items-center gap-1.5 truncate">
            <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="truncate">{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="shrink-0 rounded p-0.5 text-emerald-600 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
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
          className="border-b border-blue-200/80 bg-blue-50/80 px-3 py-2 text-xs text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200"
        >
          {batchState.status === 'idle' && importTarget && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <FolderIcon className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                <span className="truncate text-[11px]">
                  已加入 {importTarget.sources.length} 个分P，可获取字幕并建立项目知识
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-testid="start-batch-import-btn"
                  onClick={startImport}
                  className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-1 text-[11px] font-medium text-white transition hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
                  title="导入所选分P的字幕与知识库"
                >
                  <DownloadIcon className="h-3 w-3" />
                  <span>导入字幕与知识库</span>
                </button>
                <button
                  type="button"
                  onClick={clearImport}
                  className="rounded p-0.5 text-blue-400 hover:text-blue-600 dark:hover:text-blue-200"
                  title="关闭提示"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}

          {batchState.status === 'running' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <RefreshIcon className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
                  <span
                    data-testid="batch-import-status-text"
                    className="truncate text-[11px] font-medium text-blue-800 dark:text-blue-200"
                  >
                    {batchState.cancelRequested
                      ? `正在取消 (${batchState.currentIndex}/${batchState.total})…`
                      : `正在导入 (${batchState.currentIndex}/${batchState.total})：${batchState.currentSourceTitle || '排队中…'}`}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="cancel-batch-import-btn"
                  disabled={batchState.cancelRequested}
                  onClick={cancelImport}
                  className="shrink-0 rounded border border-blue-300 bg-white px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-neutral-800 dark:text-blue-300 dark:hover:bg-neutral-700"
                >
                  取消
                </button>
              </div>
              <p
                data-testid="batch-import-background-hint"
                className="text-[10px] text-blue-600/80 dark:text-blue-300/80"
              >
                导入在后台进行，关闭面板不会中断；可在工作区查看进度。
              </p>
            </div>
          )}

          {(batchState.status === 'completed' ||
            batchState.status === 'cancelled' ||
            batchState.status === 'interrupted') && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {batchState.status === 'completed' && batchState.failureCount === 0 ? (
                    <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  )}
                  {batchState.status === 'completed' && (
                    <span
                      data-testid="batch-import-result-summary"
                      className="truncate text-[11px] font-medium text-blue-900 dark:text-blue-100"
                    >
                      {batchState.failureCount === 0
                        ? `导入完成：全部 ${batchState.successCount} 个分P已导入知识库`
                        : `导入完成：成功 ${batchState.successCount} 个，失败 ${batchState.failureCount} 个`}
                    </span>
                  )}
                  {batchState.status === 'cancelled' && (
                    <span
                      data-testid="batch-import-cancelled-summary"
                      className="truncate text-[11px] font-medium text-neutral-700 dark:text-neutral-300"
                    >
                      {batchState.successCount > 0
                        ? `已取消导入（已完成 ${batchState.successCount} 个）`
                        : '已取消导入'}
                    </span>
                  )}
                  {batchState.status === 'interrupted' && (
                    <span
                      data-testid="batch-import-interrupted-summary"
                      className="truncate text-[11px] font-medium text-amber-800 dark:text-amber-200"
                    >
                      导入被中断（已完成 {batchState.successCount}/{batchState.total}）
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {batchState.retryableCount > 0 && (
                    <button
                      type="button"
                      data-testid="retry-batch-import-btn"
                      onClick={retryImport}
                      className="rounded border border-blue-300 bg-white px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-neutral-800 dark:text-blue-300 dark:hover:bg-neutral-700"
                    >
                      {batchState.status === 'interrupted'
                        ? '继续导入'
                        : `重试未完成的 ${batchState.retryableCount} 个`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={clearImport}
                    className="rounded p-0.5 text-blue-400 hover:text-blue-600 dark:hover:text-blue-200"
                    title="关闭提示"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </div>
              </div>
              {batchState.results.some((r) => r.status === 'failed') && (
                <ul className="max-h-20 space-y-0.5 overflow-y-auto text-[10px] text-red-700 dark:text-red-300">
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
              className="mt-1 text-[10px] text-red-600 dark:text-red-400"
            >
              {importActionError}
            </p>
          )}
        </div>
      )}

      {/* Inline Create Form */}
      {isCreateOpen && (
        <div className="border-b border-neutral-200/80 bg-neutral-50/90 p-3 dark:border-neutral-800 dark:bg-neutral-800/50">
          <form onSubmit={handleCreateProject} className="space-y-2">
            <div className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
              {!isDefaultCurrentOnly ? '新建项目并加入所选 P' : '新建项目并加入当前视频'}
            </div>
            <input
              type="text"
              autoFocus
              placeholder="项目名称（例如：机器学习核心实战）"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              disabled={isCreating}
              className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:placeholder:text-neutral-500"
            />
            <input
              type="text"
              placeholder="项目描述（选填）"
              value={newProjectDesc}
              onChange={(e) => setNewProjectDesc(e.target.value)}
              disabled={isCreating}
              className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:placeholder:text-neutral-500"
            />
            <div className="flex items-center justify-end gap-2 pt-1">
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
                className="rounded px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-700/60"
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
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-600"
              >
                {isCreating ? (
                  <>
                    <RefreshIcon className="h-3 w-3 animate-spin" />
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
        <div className="border-b border-neutral-100 px-3 py-1.5 dark:border-neutral-800/80">
          <div className="relative flex items-center">
            <SearchIcon className="absolute left-2.5 h-3.5 w-3.5 text-neutral-400" />
            <input
              type="text"
              placeholder="搜索项目…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-md bg-neutral-100 py-1 pl-8 pr-7 text-xs text-neutral-800 placeholder:text-neutral-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 dark:bg-neutral-800 dark:text-neutral-200 dark:placeholder:text-neutral-500 dark:focus:bg-neutral-700"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
                title="清空搜索"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Projects List */}
      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {loadingProjects ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-neutral-400 space-y-2">
            <RefreshIcon className="h-4 w-4 animate-spin text-blue-500" />
            <span>加载项目列表中…</span>
          </div>
        ) : projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 text-neutral-400 dark:bg-neutral-800">
              <FolderIcon className="h-5 w-5" />
            </div>
            <p className="mt-2 text-xs font-medium text-neutral-700 dark:text-neutral-300">暂无项目</p>
            <p className="mt-0.5 text-[11px] text-neutral-400">
              新建项目即可将当前视频放入其中整理与学习
            </p>
            <button
              type="button"
              disabled={isCreating || actionLoadingProjectId !== null}
              onClick={() => setIsCreateOpen(true)}
              className="mt-3 inline-flex items-center gap-1 rounded-md bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-950/60 dark:text-blue-300"
            >
              <PlusIcon className="h-3 w-3" />
              <span>新建第一个项目</span>
            </button>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="py-8 text-center text-xs text-neutral-400">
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
                className="group flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-2 text-xs transition hover:border-neutral-200/80 hover:bg-neutral-50/80 dark:hover:border-neutral-800 dark:hover:bg-neutral-800/60"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <FolderIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-400 group-hover:text-blue-500" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-neutral-800 dark:text-neutral-200">
                      {p.name}
                    </div>
                    {p.description && (
                      <div className="truncate text-[11px] text-neutral-400 dark:text-neutral-500">
                        {p.description}
                      </div>
                    )}
                  </div>
                </div>

                <div className="shrink-0">
                  {showStaticMember ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                      <CheckIcon className="h-3 w-3" />
                      <span>已加入</span>
                    </span>
                  ) : isActionLoading ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-600 dark:bg-blue-950/60 dark:text-blue-300">
                      <RefreshIcon className="h-3 w-3 animate-spin" />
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
                      className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition hover:bg-blue-50 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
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
