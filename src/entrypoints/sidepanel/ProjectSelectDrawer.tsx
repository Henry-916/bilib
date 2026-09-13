import { useEffect, useMemo, useState } from 'react';
import { videoKey as makeVideoKey, type VideoInfo, type VideoRef } from '@/core/transcript';
import { useProjects, type UseProjectsResult } from './useProjects';
import {
  AlertCircleIcon,
  CheckIcon,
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
  } = hook;

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const stableVideo = useMemo<VideoRef | null>(
    () => (video ? { tid: video.tid, vid: video.vid } : null),
    [video?.tid, video?.vid],
  );
  const currentVideoKey = stableVideo ? makeVideoKey(stableVideo) : null;

  // Clear drawer transient states (create form, search, success banner, error)
  // whenever video identity or isOpen changes
  useEffect(() => {
    setIsCreateOpen(false);
    setNewProjectName('');
    setNewProjectDesc('');
    setSearchQuery('');
    setSuccessMessage(null);
    clearError();
  }, [isOpen, currentVideoKey, clearError]);

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return projects;
    const query = searchQuery.trim().toLowerCase();
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        (p.description && p.description.toLowerCase().includes(query)),
    );
  }, [projects, searchQuery]);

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
            onClick={() => {
              clearError();
              setIsCreateOpen((prev) => !prev);
            }}
            className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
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
      ) : (
        <div className="flex items-center gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
          <span>当前标签页未检测到视频，无法将视频加入项目</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-center gap-1.5 truncate">
            <AlertCircleIcon className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={clearError}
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

      {/* Inline Create Form */}
      {isCreateOpen && (
        <div className="border-b border-neutral-200/80 bg-neutral-50/90 p-3 dark:border-neutral-800 dark:bg-neutral-800/50">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newProjectName.trim()) return;
              clearError();
              const created = await createProjectAndAddCurrentVideo(newProjectName, newProjectDesc);
              if (created) {
                setNewProjectName('');
                setNewProjectDesc('');
                setIsCreateOpen(false);
                setSuccessMessage(`已创建并加入项目「${created.name}」`);
              }
            }}
            className="space-y-2"
          >
            <div className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
              新建项目并加入当前视频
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
                }}
                disabled={isCreating}
                className="rounded px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-700/60"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!newProjectName.trim() || isCreating || !video}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-600"
              >
                {isCreating ? (
                  <>
                    <RefreshIcon className="h-3 w-3 animate-spin" />
                    <span>创建中…</span>
                  </>
                ) : (
                  <span>创建并加入</span>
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
              onClick={() => setIsCreateOpen(true)}
              className="mt-3 inline-flex items-center gap-1 rounded-md bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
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
                  {isMember ? (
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
                      disabled={!video || isCreating || actionLoadingProjectId != null}
                      onClick={async () => {
                        const ok = await addCurrentVideoToProject(p.id);
                        if (ok) {
                          setSuccessMessage(`已将视频加入「${p.name}」`);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition hover:bg-blue-50 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                      title={video ? `加入到 ${p.name}` : '当前无视频'}
                    >
                      <PlusIcon className="h-3 w-3" />
                      <span>加入</span>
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
