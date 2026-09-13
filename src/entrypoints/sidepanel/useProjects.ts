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
  const { enabled = true } = options;

  const stableVideo = useMemo<VideoRef | null>(
    () => (video ? { tid: video.tid, vid: video.vid } : null),
    [video?.tid, video?.vid],
  );
  const currentVideoKey = stableVideo ? makeVideoKey(stableVideo) : null;

  const [projects, setProjects] = useState<Project[]>([]);
  const [memberProjectIds, setMemberProjectIds] = useState<Set<string>>(() => new Set());
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMemberships, setLoadingMemberships] = useState(false);
  const [actionLoadingProjectId, setActionLoadingProjectId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stale guards
  const videoKeyRef = useRef<string | null>(currentVideoKey);
  const videoRef = useRef<VideoInfo | VideoRef | null>(video);
  const projectsGenRef = useRef(0);
  const membershipsGenRef = useRef(0);

  videoKeyRef.current = currentVideoKey;
  videoRef.current = video;

  // Clear memberships immediately if current video changes to avoid showing stale membership
  useEffect(() => {
    setMemberProjectIds(new Set());
    setError(null);
  }, [currentVideoKey]);

  const fetchProjects = useCallback(async () => {
    const gen = ++projectsGenRef.current;
    setLoadingProjects(true);
    try {
      const list = await send({ type: 'GET_PROJECTS' });
      if (gen !== projectsGenRef.current) return;
      const sorted = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      setProjects(sorted);
    } catch (err) {
      if (gen !== projectsGenRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === projectsGenRef.current) {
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
      setLoadingMemberships(true);
      try {
        const sourceProjects = await send({
          type: 'GET_SOURCE_PROJECTS',
          video: { tid: targetVideo.tid, vid: targetVideo.vid },
        });
        if (gen !== membershipsGenRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        const ids = sourceProjects.map((p) => p.id);
        setMemberProjectIds(new Set(ids));
      } catch (err) {
        if (gen !== membershipsGenRef.current) return;
        if (videoKeyRef.current !== vKey) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === membershipsGenRef.current) {
          setLoadingMemberships(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled) return;
    void fetchProjects();
  }, [enabled, fetchProjects]);

  useEffect(() => {
    if (!enabled) return;
    if (!currentVideoKey || !stableVideo) {
      setMemberProjectIds(new Set());
      return;
    }
    void fetchMemberships(currentVideoKey, video);
  }, [enabled, currentVideoKey, stableVideo, video, fetchMemberships]);

  const refresh = useCallback(async () => {
    setError(null);
    await Promise.all([
      fetchProjects(),
      fetchMemberships(videoKeyRef.current, videoRef.current),
    ]);
  }, [fetchProjects, fetchMemberships]);

  const addCurrentVideoToProject = useCallback(async (projectId: string): Promise<boolean> => {
    const targetVideo = videoRef.current;
    const targetKey = videoKeyRef.current;
    if (!targetVideo || !targetKey) {
      setError('当前没有检测到视频，无法加入项目');
      return false;
    }

    setActionLoadingProjectId(projectId);
    setError(null);

    try {
      await send({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId,
        video: targetVideo,
      });

      // Does not claim membership succeeds until durable response succeeds
      if (videoKeyRef.current === targetKey) {
        setMemberProjectIds((prev) => new Set([...prev, projectId]));
      }

      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setActionLoadingProjectId(null);
    }
  }, []);

  const createProjectAndAddCurrentVideo = useCallback(
    async (name: string, description?: string): Promise<Project | null> => {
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

      setIsCreating(true);
      setError(null);

      try {
        const created = await send({
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: trimmedName,
          description: description?.trim() || undefined,
          video: targetVideo,
        });

        // Update local state only after durable response succeeds
        setProjects((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);

        // Mark as member only after durable atomic operation succeeded and video hasn't switched
        if (videoKeyRef.current === targetKey) {
          setMemberProjectIds((prev) => new Set([...prev, created.id]));
        }

        return created;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setIsCreating(false);
      }
    },
    [],
  );

  return {
    projects,
    memberProjectIds,
    loadingProjects,
    loadingMemberships,
    loading: loadingProjects || loadingMemberships,
    actionLoadingProjectId,
    isCreating,
    error,
    clearError: () => setError(null),
    refresh,
    addCurrentVideoToProject,
    createProjectAndAddCurrentVideo,
  };
}
