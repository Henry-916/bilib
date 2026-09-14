import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { send, type Project } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo, type VideoRef } from '@/core/transcript';

export type { Project };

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
}

export interface UseProjectsResult {
  projects: Project[];
  memberProjectIds: Set<string>;
  loadingProjects: boolean;
  loadingMemberships: boolean;
  loading: boolean;
  actionLoadingProjectId: string | null;
  isCreating: boolean;
  error: string | null;
  clearError: () => void;
  refresh: () => Promise<void>;
  addCurrentVideoToProject: (projectId: string) => Promise<boolean>;
  createProjectAndAddCurrentVideo: (name: string, description?: string) => Promise<Project | null>;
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

export function useProjects(
  video: VideoInfo | VideoRef | null,
  options: UseProjectsOptions = {},
): UseProjectsResult {
  const isOpen = options.isOpen ?? options.enabled ?? true;
  const enabled = options.enabled ?? true;

  const stableVideo = useMemo<VideoRef | null>(
    () => (video ? { tid: video.tid, vid: video.vid } : null),
    [video?.tid, video?.vid],
  );
  const currentVideoKey = stableVideo ? makeVideoKey(stableVideo) : null;
  const sessionKey = `${isOpen ? 'open' : 'closed'}:${enabled ? 'enabled' : 'disabled'}:${currentVideoKey ?? ''}`;
  const shouldLoadMemberships = Boolean(enabled && isOpen && currentVideoKey);

  const [projects, setProjects] = useState<Project[]>([]);
  const [memberProjectIds, setMemberProjectIds] = useState<Set<string>>(() => new Set());
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMemberships, setLoadingMemberships] = useState(shouldLoadMemberships);
  const [actionLoadingProjectId, setActionLoadingProjectId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Synchronous session invalidation during render:
  // When video identity, enabled, or isOpen changes, immediately clear membership IDs and transient loading/error states
  // so the consumer sees a clean slate before any new fetch settles or rejects.
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    setMemberProjectIds(new Set());
    setLoadingProjects(false);
    setLoadingMemberships(shouldLoadMemberships);
    setActionLoadingProjectId(null);
    setIsCreating(false);
    setError(null);
  }

  // Stale guards
  const videoKeyRef = useRef<string | null>(currentVideoKey);
  const videoRef = useRef<VideoInfo | VideoRef | null>(video);
  const isOpenRef = useRef(isOpen);
  const sessionKeyRef = useRef(sessionKey);
  const operationGenRef = useRef(0);
  const projectsGenRef = useRef(0);
  const membershipsGenRef = useRef(0);

  // Invalidate in-flight generations during render when video identity or isOpen changes
  if (sessionKeyRef.current !== sessionKey) {
    sessionKeyRef.current = sessionKey;
    operationGenRef.current += 1;
    projectsGenRef.current += 1;
    membershipsGenRef.current += 1;
  }

  videoKeyRef.current = currentVideoKey;
  videoRef.current = video;
  isOpenRef.current = isOpen;

  const fetchProjects = useCallback(async () => {
    const gen = ++projectsGenRef.current;
    const opSessionKey = sessionKeyRef.current;
    setLoadingProjects(true);
    try {
      const list = await send({ type: 'GET_PROJECTS' });
      if (gen !== projectsGenRef.current || opSessionKey !== sessionKeyRef.current) return;
      const sorted = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      setProjects(sorted);
    } catch (err) {
      if (gen !== projectsGenRef.current || opSessionKey !== sessionKeyRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === projectsGenRef.current && opSessionKey === sessionKeyRef.current) {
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
      const opSessionKey = sessionKeyRef.current;
      setLoadingMemberships(true);
      try {
        const sourceProjects = await send({
          type: 'GET_SOURCE_PROJECTS',
          video: { tid: targetVideo.tid, vid: targetVideo.vid },
        });
        if (gen !== membershipsGenRef.current || opSessionKey !== sessionKeyRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        const ids = sourceProjects.map((p) => p.id);
        setMemberProjectIds(new Set(ids));
      } catch (err) {
        if (gen !== membershipsGenRef.current || opSessionKey !== sessionKeyRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === membershipsGenRef.current && opSessionKey === sessionKeyRef.current) {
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
    if (!isOpenRef.current) return false;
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

    const opGen = ++operationGenRef.current;
    const opSessionKey = sessionKeyRef.current;
    setActionLoadingProjectId(projectId);
    setError(null);

    try {
      await send({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId,
        video: targetVideo,
      });

      // Does not claim membership succeeds unless this operation generation is still the active session
      if (
        opGen === operationGenRef.current &&
        opSessionKey === sessionKeyRef.current &&
        videoKeyRef.current === targetKey &&
        isOpenRef.current
      ) {
        setMemberProjectIds((prev) => new Set([...prev, projectId]));
        setActionLoadingProjectId(null);
        return true;
      }

      return false;
    } catch (err) {
      if (
        opGen === operationGenRef.current &&
        opSessionKey === sessionKeyRef.current &&
        videoKeyRef.current === targetKey &&
        isOpenRef.current
      ) {
        setError(err instanceof Error ? err.message : String(err));
        setActionLoadingProjectId(null);
      }
      return false;
    }
  }, []);

  const createProjectAndAddCurrentVideo = useCallback(
    async (name: string, description?: string): Promise<Project | null> => {
      if (!isOpenRef.current) return null;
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

      const opGen = ++operationGenRef.current;
      const opSessionKey = sessionKeyRef.current;
      setIsCreating(true);
      setError(null);

      try {
        const created = await send({
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: trimmedName,
          description: description?.trim() || undefined,
          video: targetVideo,
        });

        // Only update local state if this operation is still valid for active session
        if (
          opGen === operationGenRef.current &&
          opSessionKey === sessionKeyRef.current &&
          videoKeyRef.current === targetKey &&
          isOpenRef.current
        ) {
          setProjects((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
          setMemberProjectIds((prev) => new Set([...prev, created.id]));
          setIsCreating(false);
          return created;
        }

        return null;
      } catch (err) {
        if (
          opGen === operationGenRef.current &&
          opSessionKey === sessionKeyRef.current &&
          videoKeyRef.current === targetKey &&
          isOpenRef.current
        ) {
          setError(err instanceof Error ? err.message : String(err));
          setIsCreating(false);
        }
        return null;
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    projects,
    memberProjectIds,
    loadingProjects,
    loadingMemberships,
    loading: loadingProjects || loadingMemberships,
    actionLoadingProjectId,
    isCreating,
    error,
    clearError,
    refresh,
    addCurrentVideoToProject,
    createProjectAndAddCurrentVideo,
  };
}
