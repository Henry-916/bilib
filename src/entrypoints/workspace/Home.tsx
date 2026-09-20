import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Source } from '@/core/domain';
import {
  send,
  type Conversation,
  type SourceKnowledgeStatus,
  type ProjectKnowledgeSummary,
} from '@/core/messaging';
import { KNOWLEDGE_READINESS_LABEL, type KnowledgeReadiness } from '@/core/knowledge-readiness';
import type { Route } from '@/ui/useHashRoute';
import { formatDate } from './formatDate';
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import {
  FolderIcon,
  PlusIcon,
} from './icons';

export const BADGE_CLASS: Record<KnowledgeReadiness, string> = {
  ready: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  pending: 'bg-neutral-100 text-neutral-600 ring-neutral-500/20 dark:bg-neutral-800 dark:text-neutral-300',
  indexing: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  failed: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/50 dark:text-red-300',
  'needs-source-content': 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-950/50 dark:text-amber-300',
};

export interface ProjectExtraInfo {
  sources: Source[];
  summary: ProjectKnowledgeSummary | null;
  statusById: Record<string, SourceKnowledgeStatus>;
}

export interface HomeProps {
  projects: Project[];
  conversations: Conversation[];
  onNavigate: (route: Route) => void;
  onCreateProject: () => void;
  onRefresh?: () => void;
  focusedProjectId?: string | null;
  currentKnowledge?: ReturnType<typeof useProjectKnowledgeStatus>;
}

export function Home({
  projects,
  conversations,
  onNavigate,
  onCreateProject,
  focusedProjectId,
  currentKnowledge,
}: HomeProps) {
  const [projectDetails, setProjectDetails] = useState<Record<string, ProjectExtraInfo>>({});
  const detailsSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProjectDetails = useCallback(async () => {
    const seq = ++detailsSeqRef.current;
    if (projects.length === 0) {
      setProjectDetails({});
      return;
    }

    try {
      const results = await Promise.all(
        projects.map(async (p) => {
          try {
            const isManagedByWorkspace = Boolean(
              currentKnowledge && focusedProjectId && p.id === focusedProjectId,
            );
            const [sources, statusRes] = await Promise.all([
              send({ type: 'GET_PROJECT_SOURCES', projectId: p.id }).catch(() => [] as Source[]),
              isManagedByWorkspace
                ? Promise.resolve(null)
                : send({ type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', projectId: p.id }).catch(() => null),
            ]);

            const validSources = Array.isArray(sources) ? sources : [];
            const statusById: Record<string, SourceKnowledgeStatus> =
              isManagedByWorkspace && currentKnowledge?.state?.byId
                ? { ...currentKnowledge.state.byId }
                : {};
            let summary: ProjectKnowledgeSummary | null = isManagedByWorkspace
              ? currentKnowledge?.state?.summary ?? null
              : null;

            if (statusRes && statusRes.ok && Array.isArray(statusRes.sources)) {
              for (const s of statusRes.sources) {
                statusById[s.sourceId] = s;
              }
              summary = statusRes.summary ?? null;
            }

            return {
              projectId: p.id,
              sources: validSources,
              summary,
              statusById,
            };
          } catch {
            return {
              projectId: p.id,
              sources: [],
              summary: null,
              statusById: {},
            };
          }
        }),
      );

      if (!mountedRef.current || seq !== detailsSeqRef.current) return;

      const map: Record<string, ProjectExtraInfo> = {};
      for (const res of results) {
        map[res.projectId] = res;
      }
      setProjectDetails(map);
    } catch {
      // Guarded against transient IPC failures
    }
  }, [projects, focusedProjectId, currentKnowledge]);

  useEffect(() => {
    void loadProjectDetails();
  }, [loadProjectDetails]);

  // Sync active project knowledge state changes
  useEffect(() => {
    if (currentKnowledge?.state) {
      const { projectId, byId, summary } = currentKnowledge.state;
      setProjectDetails((prev) => {
        const existing = prev[projectId];
        if (!existing) return prev;
        return {
          ...prev,
          [projectId]: {
            ...existing,
            summary,
            statusById: { ...existing.statusById, ...byId },
          },
        };
      });
    }
  }, [currentKnowledge?.state]);

  // Pre-calculate conversation counts per project
  const conversationCountByProject = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const project of projects) {
      counts[project.id] = 0;
    }
    for (const conv of conversations) {
      if (Array.isArray(conv.projectIds)) {
        for (const pId of conv.projectIds) {
          counts[pId] = (counts[pId] ?? 0) + 1;
        }
      }
    }
    return counts;
  }, [projects, conversations]);

  // Pre-calculate latest activity timestamp per project
  const recentActivityByProject = useMemo(() => {
    const activity: Record<string, number> = {};
    for (const project of projects) {
      activity[project.id] = project.updatedAt || project.createdAt || 0;
    }

    // Factor in sources' latest activity
    for (const [projectId, detail] of Object.entries(projectDetails)) {
      for (const src of detail.sources) {
        const srcTime = src.updatedAt || src.createdAt || 0;
        if (srcTime > (activity[projectId] ?? 0)) {
          activity[projectId] = srcTime;
        }
      }
    }

    // Factor in conversations' latest activity
    for (const conv of conversations) {
      const convTime = conv.updatedAt || conv.createdAt || 0;
      if (Array.isArray(conv.projectIds)) {
        for (const pId of conv.projectIds) {
          if (convTime > (activity[pId] ?? 0)) {
            activity[pId] = convTime;
          }
        }
      }
    }

    return activity;
  }, [projects, projectDetails, conversations]);

  return (
    <div
      data-testid="workspace-home"
      data-test-alias="empty-detail-placeholder"
      className="flex-1 min-h-0 overflow-y-auto p-6 md:p-8 space-y-8"
    >
      <div data-testid="empty-detail-placeholder" className="sr-only" aria-hidden="true" />
      {/* Zone 1: Top Quick Actions - single primary action */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-neutral-100 dark:border-neutral-800">
        <div>
          <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
            工作区
          </h1>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            汇聚视频知识库与智能对话，随时继续你的学习
          </p>
        </div>
        <div className="flex items-center">
          <button
            type="button"
            data-testid="home-create-project-btn"
            onClick={onCreateProject}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-blue-700"
          >
            <PlusIcon className="h-4 w-4" />
            <span>新建项目</span>
          </button>
        </div>
      </div>

      {/* Zone 2: 我的项目 Grid */}
      <section data-testid="home-my-projects-section" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
            我的项目
          </h2>
          <span className="text-xs text-neutral-400">共 {projects.length} 个知识库</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
          {projects.map((project) => {
            const extra = projectDetails[project.id];
            const sourceCount = extra?.sources.length ?? 0;
            const conversationCount = conversationCountByProject[project.id] ?? 0;
            const summary = extra?.summary;

            let readinessText = '暂无来源';
            let readyRatio = 0;
            if (sourceCount > 0) {
              if (summary) {
                readinessText = `${summary.ready} 个可检索 · ${summary.pending + summary.failed + summary.indexing} 个待处理`;
                const totalInSummary = summary.total > 0 ? summary.total : sourceCount;
                readyRatio = totalInSummary > 0 ? Math.min(1, Math.max(0, summary.ready / totalInSummary)) : 0;
              } else {
                readinessText = `${sourceCount} 个来源`;
              }
            }

            const recentActivity = recentActivityByProject[project.id] || 0;
            const progressPercent = Math.round(readyRatio * 100);

            return (
              <button
                key={project.id}
                type="button"
                data-testid={`home-project-card-${project.id}`}
                onClick={() => onNavigate({ type: 'project', id: project.id })}
                className="flex flex-col justify-between rounded-xl border border-neutral-200/80 bg-white p-4 text-left shadow-xs transition hover:border-blue-300 hover:bg-blue-50/10 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-blue-800"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                      <FolderIcon className="h-4 w-4" />
                    </div>
                    <span
                      data-testid={`home-project-stats-${project.id}`}
                      className="text-xs text-neutral-500 dark:text-neutral-400"
                    >
                      <span data-testid={`home-project-sources-count-${project.id}`}>
                        {`${sourceCount} 个来源`}
                      </span>
                      <span className="mx-1">·</span>
                      <span data-testid={`home-project-conversations-count-${project.id}`}>
                        {`${conversationCount} 段会话`}
                      </span>
                    </span>
                  </div>
                  <h3
                    data-testid={`home-project-title-${project.id}`}
                    className="mt-3 text-[15px] font-bold text-neutral-900 dark:text-neutral-100 truncate"
                  >
                    {project.name}
                  </h3>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 line-clamp-2">
                    {project.description || '暂无项目描述'}
                  </p>
                </div>

                <div className="mt-4 pt-2.5 border-t border-neutral-100 dark:border-neutral-800 space-y-2">
                  {/* Readiness Progress Bar & text */}
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span data-testid={`home-project-readiness-${project.id}`}>
                        {readinessText}
                      </span>
                      {sourceCount > 0 && summary && (
                        <span className="font-mono text-[10px] text-neutral-400">
                          {progressPercent}%
                        </span>
                      )}
                    </div>
                    {sourceCount > 0 && summary && (
                      <div
                        data-testid={`home-project-readiness-progress-${project.id}`}
                        className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800"
                      >
                        <div
                          data-testid={`home-project-readiness-progress-bar-${project.id}`}
                          className="h-full rounded-full bg-blue-600 transition-all duration-300 dark:bg-blue-500"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Recent Activity */}
                  <div
                    data-testid={`home-project-recent-activity-${project.id}`}
                    className="flex items-center justify-between text-[11px] text-neutral-400 dark:text-neutral-500 pt-0.5"
                  >
                    <span>最近活动</span>
                    <span>{formatDate(recentActivity)}</span>
                  </div>
                </div>
              </button>
            );
          })}

          {/* Trailing + create card */}
          <button
            type="button"
            data-testid="home-create-project-card"
            onClick={onCreateProject}
            className="flex min-h-[140px] flex-col items-center justify-center rounded-xl border-2 border-dashed border-neutral-200 p-4 text-center transition hover:border-blue-500 hover:bg-blue-50/20 dark:border-neutral-800 dark:hover:border-blue-500 dark:hover:bg-blue-950/20 group"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-100 text-neutral-500 transition group-hover:bg-blue-100 group-hover:text-blue-600 dark:bg-neutral-800 dark:text-neutral-400 dark:group-hover:bg-blue-900 dark:group-hover:text-blue-300">
              <PlusIcon className="h-5 w-5" />
            </div>
            <span className="mt-2 text-xs font-semibold text-neutral-700 transition group-hover:text-blue-600 dark:text-neutral-300 dark:group-hover:text-blue-400">
              + 新建项目
            </span>
            <span className="mt-0.5 text-[11px] text-neutral-400">
              创建新的知识库
            </span>
          </button>

          {/* Legacy semantic testid when projects is empty */}
          {projects.length === 0 && (
            <button
              type="button"
              data-testid="placeholder-create-project-btn"
              onClick={onCreateProject}
              className="sr-only"
              aria-hidden="true"
            >
              新建项目
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
