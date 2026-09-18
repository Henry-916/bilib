import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { send, type Project } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo, type VideoRef } from '@/core/transcript';

export type { Project };

export interface ProjectBatchResult {
  succeeded: VideoInfo[];
  failed: VideoInfo[];
  stale: boolean;
}

export interface UseProjectsBatchMethods {
  addVideosToProject: (projectId: string, videos: VideoInfo[]) => Promise<ProjectBatchResult>;
  createProjectAndAddVideos: (
    name: string,
    description: string | undefined,
    videos: VideoInfo[],
  ) => Promise<{ project: Project | null; result: ProjectBatchResult }>;
}

export interface UseProjectsOptions {
  /**
   * When false, suppress automatic background IPC calls until requested.
   * Default: true.
   */
  enabled?: boolean;
  /**
   * Drawer open state to scope active operation generations and loading/error states.
   * Default: value of enabled or true.
   */
  isOpen?: boolean;
  /**
   * Scopes active mutation generations and loading/error states (e.g. drawer open/closed).
   * When mutationActive becomes false, in-flight mutations are invalidated and loading/creating states are cleared,
   * while read queries (projects list and current-video memberships) remain active and continuous.
   * Default: value of isOpen ?? enabled ?? true.
   */
  mutationActive?: boolean;
}

export interface UseProjectsResult {
  projects: Project[];
  memberProjectIds: Set<string>;
  loadingProjects: boolean;
  loadingMemberships: boolean;
  loading: boolean;
  hasLoadedProjects: boolean;
  actionLoadingProjectId: string | null;
  isCreating: boolean;
  error: string | null;
  clearError: () => void;
  refresh: () => Promise<void>;
  addCurrentVideoToProject: (projectId: string) => Promise<boolean>;
  createProjectAndAddCurrentVideo: (name: string, description?: string) => Promise<Project | null>;
  addVideosToProject?: (projectId: string, videos: VideoInfo[]) => Promise<ProjectBatchResult>;
  createProjectAndAddVideos?: (
    name: string,
    description: string | undefined,
    videos: VideoInfo[],
  ) => Promise<{ project: Project | null; result: ProjectBatchResult }>;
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

function dedupeVideos(videos: VideoInfo[]): VideoInfo[] {
  const seen = new Set<string>();
  const deduped: VideoInfo[] = [];
  for (const v of videos) {
    if (!v) continue;
    const key = typeof v.tid === 'string' && typeof v.vid === 'string' ? makeVideoKey(v) : null;
    if (key) {
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(v);
      }
    } else {
      deduped.push(v);
    }
  }
  return deduped;
}

export function useProjects(
  video: VideoInfo | VideoRef | null,
  options: UseProjectsOptions = {},
): UseProjectsResult & UseProjectsBatchMethods {
  const isOpen = options.isOpen ?? options.enabled ?? true;
  const enabled = options.enabled ?? true;
  const mutationActive = options.mutationActive ?? options.isOpen ?? options.enabled ?? true;

  const stableVideo = useMemo<VideoRef | null>(
    () => (video ? { tid: video.tid, vid: video.vid } : null),
    [video?.tid, video?.vid],
  );
  const currentVideoKey = stableVideo ? makeVideoKey(stableVideo) : null;
  const readSessionKey = `${isOpen ? 'open' : 'closed'}:${enabled ? 'enabled' : 'disabled'}:${currentVideoKey ?? ''}`;
  const projectsListSessionKey = `${isOpen ? 'open' : 'closed'}:${enabled ? 'enabled' : 'disabled'}`;
  const mutationSessionKey = `${mutationActive ? 'active' : 'inactive'}:${currentVideoKey ?? ''}`;
  const shouldLoadMemberships = Boolean(enabled && isOpen && currentVideoKey);

  const [projects, setProjects] = useState<Project[]>([]);
  const [memberProjectIds, setMemberProjectIds] = useState<Set<string>>(() => new Set());
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMemberships, setLoadingMemberships] = useState(shouldLoadMemberships);
  const [hasLoadedProjects, setHasLoadedProjects] = useState(false);
  const [actionLoadingProjectId, setActionLoadingProjectId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Synchronous read session invalidation during render:
  // When video identity, enabled, or isOpen changes, clear membership IDs and transient loading states for reads.
  const [prevReadSessionKey, setPrevReadSessionKey] = useState(readSessionKey);
  if (prevReadSessionKey !== readSessionKey) {
    setPrevReadSessionKey(readSessionKey);
    setMemberProjectIds(new Set());
    setLoadingProjects(false);
    setLoadingMemberships(shouldLoadMemberships);
  }

  // Synchronous projects list lifecycle invalidation:
  // Project list is NOT scoped by video. When enabled or isOpen changes (e.g. drawer closed or disabled),
  // reset hasLoadedProjects so that stale lists or closed state do not report true.
  const [prevProjectsListSessionKey, setPrevProjectsListSessionKey] = useState(projectsListSessionKey);
  if (prevProjectsListSessionKey !== projectsListSessionKey) {
    setPrevProjectsListSessionKey(projectsListSessionKey);
    setHasLoadedProjects(false);
  }

  // In-hook mutation concurrency busy guard ref
  const isMutatingRef = useRef(false);

  // Synchronous mutation session invalidation during render:
  // When video identity or mutationActive changes (e.g. drawer closes or video switches),
  // immediately clear actionLoadingProjectId, isCreating, and error, and release the busy guard.
  // Normal current-video membership read state is preserved!
  const [prevMutationSessionKey, setPrevMutationSessionKey] = useState(mutationSessionKey);
  if (prevMutationSessionKey !== mutationSessionKey) {
    setPrevMutationSessionKey(mutationSessionKey);
    setActionLoadingProjectId(null);
    setIsCreating(false);
    setError(null);
    isMutatingRef.current = false;
  }

  // Stale guards
  const videoKeyRef = useRef<string | null>(currentVideoKey);
  const videoRef = useRef<VideoInfo | VideoRef | null>(video);
  const isOpenRef = useRef(isOpen);
  const mutationActiveRef = useRef(mutationActive);
  const readSessionKeyRef = useRef(readSessionKey);
  const projectsListSessionKeyRef = useRef(projectsListSessionKey);
  const mutationSessionKeyRef = useRef(mutationSessionKey);
  const mutationGenRef = useRef(0);
  const projectsGenRef = useRef(0);
  const membershipsGenRef = useRef(0);

  // Invalidate in-flight read generations when readSessionKey changes
  if (readSessionKeyRef.current !== readSessionKey) {
    readSessionKeyRef.current = readSessionKey;
    membershipsGenRef.current += 1;
  }

  // Invalidate in-flight projects list generation only when enabled/isOpen changes
  if (projectsListSessionKeyRef.current !== projectsListSessionKey) {
    projectsListSessionKeyRef.current = projectsListSessionKey;
    projectsGenRef.current += 1;
  }

  // Invalidate in-flight mutation generations when mutationSessionKey changes
  if (mutationSessionKeyRef.current !== mutationSessionKey) {
    mutationSessionKeyRef.current = mutationSessionKey;
    mutationGenRef.current += 1;
    isMutatingRef.current = false;
  }

  videoKeyRef.current = currentVideoKey;
  videoRef.current = video;
  isOpenRef.current = isOpen;
  mutationActiveRef.current = mutationActive;

  const fetchProjects = useCallback(async () => {
    const gen = ++projectsGenRef.current;
    const opSessionKey = projectsListSessionKeyRef.current;
    setLoadingProjects(true);
    try {
      const list = await send({ type: 'GET_PROJECTS' });
      if (gen !== projectsGenRef.current || opSessionKey !== projectsListSessionKeyRef.current) return;
      const sorted = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      setProjects(sorted);
      setHasLoadedProjects(true);
    } catch (err) {
      if (gen !== projectsGenRef.current || opSessionKey !== projectsListSessionKeyRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === projectsGenRef.current && opSessionKey === projectsListSessionKeyRef.current) {
        setLoadingProjects(false);
      }
    }
  }, []);

  const fetchMemberships = useCallback(
    async (vKey: string | null, targetVideo: VideoInfo | VideoRef | null) => {
      if (!vKey || !targetVideo) {
        setMemberProjectIds(new Set());
        setLoadingMemberships(false);
        return;
      }
      const gen = ++membershipsGenRef.current;
      const opSessionKey = readSessionKeyRef.current;
      setLoadingMemberships(true);
      try {
        const sourceProjects = await send({
          type: 'GET_SOURCE_PROJECTS',
          video: { tid: targetVideo.tid, vid: targetVideo.vid },
        });
        if (gen !== membershipsGenRef.current || opSessionKey !== readSessionKeyRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        const ids = sourceProjects.map((p) => p.id);
        setMemberProjectIds(new Set(ids));
      } catch (err) {
        if (gen !== membershipsGenRef.current || opSessionKey !== readSessionKeyRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === membershipsGenRef.current && opSessionKey === readSessionKeyRef.current) {
          setLoadingMemberships(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled || !isOpen) return;
    void fetchProjects();
  }, [enabled, isOpen, fetchProjects]);

  useEffect(() => {
    if (!enabled || !isOpen) return;
    if (!currentVideoKey || !stableVideo) {
      setMemberProjectIds(new Set());
      setLoadingMemberships(false);
      return;
    }
    void fetchMemberships(currentVideoKey, video);
  }, [enabled, isOpen, currentVideoKey, stableVideo, video, fetchMemberships]);

  const refresh = useCallback(async () => {
    if (!isOpenRef.current) return;
    setError(null);
    await Promise.all([
      fetchProjects(),
      fetchMemberships(videoKeyRef.current, videoRef.current),
    ]);
  }, [fetchProjects, fetchMemberships]);

  const addCurrentVideoToProject = useCallback(async (projectId: string): Promise<boolean> => {
    if (!mutationActiveRef.current) return false;
    if (isMutatingRef.current) return false;

    const targetVideo = videoRef.current;
    const targetKey = videoKeyRef.current;
    if (!targetVideo || !targetKey) {
      setError('当前没有检测到视频，无法加入项目');
      return false;
    }
    if (!isVideoInfo(targetVideo)) {
      setError('视频信息不完整（缺少标题或链接），无法加入项目');
      return false;
    }

    const opGen = ++mutationGenRef.current;
    const opMutationSessionKey = mutationSessionKeyRef.current;
    isMutatingRef.current = true;
    setActionLoadingProjectId(projectId);
    setError(null);

    try {
      await send({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId,
        video: targetVideo,
      });

      // Does not claim membership succeeds unless this mutation generation is still the active session
      if (
        opGen === mutationGenRef.current &&
        opMutationSessionKey === mutationSessionKeyRef.current &&
        videoKeyRef.current === targetKey &&
        mutationActiveRef.current
      ) {
        setMemberProjectIds((prev) => new Set([...prev, projectId]));
        setActionLoadingProjectId(null);
        return true;
      }

      return false;
    } catch (err) {
      if (
        opGen === mutationGenRef.current &&
        opMutationSessionKey === mutationSessionKeyRef.current &&
        videoKeyRef.current === targetKey &&
        mutationActiveRef.current
      ) {
        setError(err instanceof Error ? err.message : String(err));
        setActionLoadingProjectId(null);
      }
      return false;
    } finally {
      if (opGen === mutationGenRef.current) {
        isMutatingRef.current = false;
      }
    }
  }, []);

  const createProjectAndAddCurrentVideo = useCallback(
    async (name: string, description?: string): Promise<Project | null> => {
      if (!mutationActiveRef.current) return null;
      if (isMutatingRef.current) return null;

      const targetVideo = videoRef.current;
      const targetKey = videoKeyRef.current;
      const trimmedName = name.trim();

      if (!trimmedName) {
        setError('项目名称不能为空');
        return null;
      }
      if (!targetVideo || !targetKey) {
        setError('当前没有检测到视频，无法加入项目');
        return null;
      }
      if (!isVideoInfo(targetVideo)) {
        setError('视频信息不完整（缺少标题或链接），无法创建项目');
        return null;
      }

      const opGen = ++mutationGenRef.current;
      const opMutationSessionKey = mutationSessionKeyRef.current;
      isMutatingRef.current = true;
      setIsCreating(true);
      setError(null);

      try {
        const created = await send({
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: trimmedName,
          description: description?.trim() || undefined,
          video: targetVideo,
        });

        // Only update local state if this operation is still valid for active mutation session
        if (
          opGen === mutationGenRef.current &&
          opMutationSessionKey === mutationSessionKeyRef.current &&
          videoKeyRef.current === targetKey &&
          mutationActiveRef.current
        ) {
          setProjects((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
          setMemberProjectIds((prev) => new Set([...prev, created.id]));
          setIsCreating(false);
          return created;
        }

        return null;
      } catch (err) {
        if (
          opGen === mutationGenRef.current &&
          opMutationSessionKey === mutationSessionKeyRef.current &&
          videoKeyRef.current === targetKey &&
          mutationActiveRef.current
        ) {
          setError(err instanceof Error ? err.message : String(err));
          setIsCreating(false);
        }
        return null;
      } finally {
        if (opGen === mutationGenRef.current) {
          isMutatingRef.current = false;
        }
      }
    },
    [],
  );

  const addVideosToProject = useCallback(
    async (projectId: string, videos: VideoInfo[]): Promise<ProjectBatchResult> => {
      if (!mutationActiveRef.current) {
        return { succeeded: [], failed: [], stale: true };
      }

      const distinctVideos = dedupeVideos(videos);

      if (isMutatingRef.current) {
        return { succeeded: [], failed: distinctVideos, stale: false };
      }

      if (distinctVideos.length === 0) {
        return { succeeded: [], failed: [], stale: false };
      }

      const trimmedProjectId = projectId.trim();
      if (!trimmedProjectId) {
        setError('项目 ID 不能为空');
        return { succeeded: [], failed: distinctVideos, stale: false };
      }

      const opGen = ++mutationGenRef.current;
      const opMutationSessionKey = mutationSessionKeyRef.current;
      const targetKey = videoKeyRef.current;
      const targetVideo = videoRef.current;

      const isStale = () => {
        return (
          opGen !== mutationGenRef.current ||
          opMutationSessionKey !== mutationSessionKeyRef.current ||
          videoKeyRef.current !== targetKey ||
          !mutationActiveRef.current
        );
      };

      isMutatingRef.current = true;
      setActionLoadingProjectId(trimmedProjectId);
      setError(null);

      const succeeded: VideoInfo[] = [];
      const failed: VideoInfo[] = [];
      let lastErrorMessage: string | null = null;

      try {
        for (const v of distinctVideos) {
          if (isStale()) {
            return { succeeded, failed, stale: true };
          }

          if (!isVideoInfo(v)) {
            failed.push(v);
            lastErrorMessage = '视频信息不完整（缺少标题或链接），无法加入项目';
            continue;
          }

          try {
            await send({
              type: 'ADD_VIDEO_TO_PROJECT',
              projectId: trimmedProjectId,
              video: v,
            });

            if (isStale()) {
              succeeded.push(v);
              return { succeeded, failed, stale: true };
            }

            succeeded.push(v);
            if (targetKey && makeVideoKey(v) === targetKey) {
              setMemberProjectIds((prev) => new Set([...prev, trimmedProjectId]));
            }
          } catch (err) {
            if (isStale()) {
              failed.push(v);
              return { succeeded, failed, stale: true };
            }
            failed.push(v);
            lastErrorMessage = err instanceof Error ? err.message : String(err);
          }
        }

        if (isStale()) {
          return { succeeded, failed, stale: true };
        }

        if (succeeded.length > 0 && targetKey && targetVideo) {
          await fetchMemberships(targetKey, targetVideo);
        }

        if (!isStale()) {
          setActionLoadingProjectId(null);
          if (failed.length > 0) {
            setError(lastErrorMessage ?? `${failed.length} 个视频添加失败`);
          }
        }

        return { succeeded, failed, stale: isStale() };
      } finally {
        if (opGen === mutationGenRef.current) {
          isMutatingRef.current = false;
        }
      }
    },
    [fetchMemberships],
  );

  const createProjectAndAddVideos = useCallback(
    async (
      name: string,
      description: string | undefined,
      videos: VideoInfo[],
    ): Promise<{ project: Project | null; result: ProjectBatchResult }> => {
      if (!mutationActiveRef.current) {
        return { project: null, result: { succeeded: [], failed: [], stale: true } };
      }

      const distinctVideos = dedupeVideos(videos);

      if (isMutatingRef.current) {
        return { project: null, result: { succeeded: [], failed: distinctVideos, stale: false } };
      }

      const trimmedName = name.trim();

      if (!trimmedName) {
        setError('项目名称不能为空');
        return { project: null, result: { succeeded: [], failed: distinctVideos, stale: false } };
      }

      if (distinctVideos.length === 0) {
        setError('请选择至少一个有效视频');
        return { project: null, result: { succeeded: [], failed: [], stale: false } };
      }

      const opGen = ++mutationGenRef.current;
      const opMutationSessionKey = mutationSessionKeyRef.current;
      const targetKey = videoKeyRef.current;
      const targetVideo = videoRef.current;

      const isStale = () => {
        return (
          opGen !== mutationGenRef.current ||
          opMutationSessionKey !== mutationSessionKeyRef.current ||
          videoKeyRef.current !== targetKey ||
          !mutationActiveRef.current
        );
      };

      isMutatingRef.current = true;
      setIsCreating(true);
      setError(null);

      let createdProject: Project | null = null;
      const succeeded: VideoInfo[] = [];
      const failed: VideoInfo[] = [];
      let lastErrorMessage: string | null = null;

      try {
        try {
          createdProject = await send({
            type: 'CREATE_PROJECT',
            name: trimmedName,
            description: description?.trim() || undefined,
          });
        } catch (err) {
          if (isStale()) {
            return { project: null, result: { succeeded: [], failed: distinctVideos, stale: true } };
          }
          setIsCreating(false);
          const errMsg = err instanceof Error ? err.message : String(err);
          setError(errMsg);
          return { project: null, result: { succeeded: [], failed: distinctVideos, stale: false } };
        }

        if (isStale()) {
          return { project: createdProject, result: { succeeded, failed, stale: true } };
        }

        setProjects((prev) => [createdProject!, ...prev.filter((p) => p.id !== createdProject!.id)]);

        for (const v of distinctVideos) {
          if (isStale()) {
            return { project: createdProject, result: { succeeded, failed, stale: true } };
          }

          if (!isVideoInfo(v)) {
            failed.push(v);
            lastErrorMessage = '视频信息不完整（缺少标题或链接），无法加入项目';
            continue;
          }

          try {
            await send({
              type: 'ADD_VIDEO_TO_PROJECT',
              projectId: createdProject.id,
              video: v,
            });

            if (isStale()) {
              succeeded.push(v);
              return { project: createdProject, result: { succeeded, failed, stale: true } };
            }

            succeeded.push(v);
            if (targetKey && makeVideoKey(v) === targetKey) {
              setMemberProjectIds((prev) => new Set([...prev, createdProject!.id]));
            }
          } catch (err) {
            if (isStale()) {
              failed.push(v);
              return { project: createdProject, result: { succeeded, failed, stale: true } };
            }
            failed.push(v);
            lastErrorMessage = err instanceof Error ? err.message : String(err);
          }
        }

        if (isStale()) {
          return { project: createdProject, result: { succeeded, failed, stale: true } };
        }

        if (succeeded.length > 0 && targetKey && targetVideo) {
          await fetchMemberships(targetKey, targetVideo);
        }

        if (!isStale()) {
          setIsCreating(false);
          if (failed.length > 0) {
            setError(lastErrorMessage ?? `${failed.length} 个视频添加失败`);
          }
        }

        return { project: createdProject, result: { succeeded, failed, stale: isStale() } };
      } finally {
        if (opGen === mutationGenRef.current) {
          isMutatingRef.current = false;
        }
      }
    },
    [fetchMemberships],
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    projects,
    memberProjectIds,
    loadingProjects,
    loadingMemberships,
    loading: loadingProjects || loadingMemberships,
    hasLoadedProjects,
    actionLoadingProjectId,
    isCreating,
    error,
    clearError,
    refresh,
    addCurrentVideoToProject,
    createProjectAndAddCurrentVideo,
    addVideosToProject,
    createProjectAndAddVideos,
  };
}
