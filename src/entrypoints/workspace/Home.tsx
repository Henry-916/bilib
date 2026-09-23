import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Source } from '@/core/domain';
import {
  send,
  type Conversation,
  type SourceKnowledgeStatus,
  type ProjectKnowledgeSummary,
} from '@/core/messaging';
import type { KnowledgeReadiness } from '@/core/knowledge-readiness';
import type { Route } from '@/ui/useHashRoute';
import { formatDate } from './formatDate';
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import { PlusIcon } from './icons';

export const BADGE_CLASS: Record<KnowledgeReadiness, string> = {
  ready: 'bg-accent-soft text-ok',
  pending: 'bg-surface-hover text-fg-muted',
  indexing: 'bg-accent-soft text-accent-text',
  failed: 'bg-[rgb(var(--vsub-danger-rgb)/0.08)] text-danger',
  'needs-source-content': 'bg-surface-hover text-warn',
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
      // Keep existing projectDetails on failure
    }
  }, [projects, focusedProjectId, currentKnowledge]);

  useEffect(() => {
    void loadProjectDetails();
  }, [loadProjectDetails]);

  // Map of conversation counts per project
  const conversationCountByProject = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const project of projects) {
      counts[project.id] = 0;
    }
    for (const conv of conversations) {
      if (Array.isArray(conv.projectIds)) {
        for (const pId of conv.projectIds) {
          if (counts[pId] !== undefined) {
            counts[pId]++;
          }
        }
      }
    }
    return counts;
  }, [projects, conversations]);

  // Calculate recent activity per project (max of project.updatedAt, latest source updatedAt, latest conversation updatedAt)
  const recentActivityByProject = useMemo(() => {
    const activity: Record<string, number> = {};
    for (const p of projects) {
      activity[p.id] = p.updatedAt || p.createdAt || 0;
    }

    // Factor in sources' latest activity
    for (const [pId, detail] of Object.entries(projectDetails)) {
      for (const s of detail.sources) {
        const sTime = s.updatedAt || s.createdAt || 0;
        if (sTime > (activity[pId] ?? 0)) {
          activity[pId] = sTime;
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
      className="flex-1 min-h-0 overflow-y-auto px-10 pt-11 pb-10"
    >
      <div data-testid="empty-detail-placeholder" className="sr-only" aria-hidden="true" />

      {/* Header: THE LIBRARY + title + description + create button */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-6">
        <div>
          <span className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label">
            The Library
          </span>
          <h1 className="mt-3 font-serif text-[30px] font-normal leading-[1.3] text-fg">
            工作区
          </h1>
          <p className="mt-2 font-sans text-[13.5px] leading-[1.7] text-fg-muted">
            每个项目是一卷书，来源是书页。翻开一卷继续读，或者新立一卷。
          </p>
        </div>
        <div className="flex items-center shrink-0">
          <button
            type="button"
            data-testid="home-create-project-btn"
            onClick={onCreateProject}
            className="inline-flex items-center gap-1.5 h-[34px] px-4 rounded border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft text-fg-strong text-[13px] hover:text-fg hover:border-[rgb(var(--vsub-accent-rgb)/0.34)] transition-colors cursor-pointer"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>新建项目</span>
          </button>
        </div>
      </div>

      {/* MY VOLUMES Section */}
      <section data-testid="home-my-projects-section" className="mt-10">
        <div className="flex items-baseline justify-between">
          <span className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label">
            My Volumes
          </span>
          <span className="font-sans text-xs text-fg-subtle">共 {projects.length} 个知识库</span>
        </div>

        <div className="mt-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {projects.map((project, idx) => {
            const extra = projectDetails[project.id];
            const sourceCount = extra?.sources.length ?? 0;
            const conversationCount = conversationCountByProject[project.id] ?? 0;
            const summary = extra?.summary;

            let readinessText = '暂无来源';
            let readyRatio = 0;
            if (sourceCount > 0) {
              if (summary) {
                if (summary.ready === summary.total && summary.total > 0) {
                  readinessText = `全部 ${summary.ready} 个可检索`;
                  readyRatio = 1;
                } else {
                  readinessText = `${summary.ready} 个可检索 · ${summary.pending + summary.failed + summary.indexing} 个待处理`;
                  const totalInSummary = summary.total > 0 ? summary.total : sourceCount;
                  readyRatio = totalInSummary > 0 ? Math.min(1, Math.max(0, summary.ready / totalInSummary)) : 0;
                }
              } else {
                readinessText = `${sourceCount} 个来源`;
              }
            }

            const recentActivity = recentActivityByProject[project.id] || 0;
            const progressPercent = Math.round(readyRatio * 100);
            const serialNumber = `Nº ${String(idx + 1).padStart(2, '0')}`;

            return (
              <button
                key={project.id}
                type="button"
                data-testid={`home-project-card-${project.id}`}
                onClick={() => onNavigate({ type: 'project', id: project.id })}
                className="flex flex-col min-h-[210px] box-border p-[18px_18px_16px_18px] bg-surface rounded-[6px] border border-[rgb(var(--vsub-accent-rgb)/0.12)] hover:border-[rgb(var(--vsub-accent-rgb)/0.34)] transition-colors text-left text-inherit cursor-pointer"
              >
                <div className="flex items-baseline justify-between w-full">
                  <span className="font-mono text-[9.5px] tracking-[0.12em] text-fg-subtle">
                    {serialNumber}
                  </span>
                  <span
                    data-testid={`home-project-stats-${project.id}`}
                    className="font-mono text-[10px] text-fg-subtle"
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
                  className="mt-4 font-serif text-[18px] leading-[1.35] text-fg font-normal truncate w-full"
                >
                  {project.name}
                </h3>
                <p className="mt-1.5 font-sans text-[12.5px] leading-[1.6] text-fg-muted line-clamp-2 w-full">
                  {project.description || '暂无项目描述'}
                </p>

                <div className="flex-1 min-h-[16px]" />

                <div className="mt-4 w-full">
                  <div className="flex items-baseline justify-between text-[11.5px] text-fg-muted">
                    <span data-testid={`home-project-readiness-${project.id}`}>
                      {readinessText}
                    </span>
                    <span className="font-mono text-[10px] text-fg-subtle">
                      {progressPercent}%
                    </span>
                  </div>

                  <div
                    data-testid={`home-project-readiness-progress-${project.id}`}
                    className="mt-[7px] h-[2px] bg-[rgb(var(--vsub-accent-rgb)/0.14)] w-full overflow-hidden"
                  >
                    <div
                      data-testid={`home-project-readiness-progress-bar-${project.id}`}
                      className="h-[2px] bg-accent transition-all duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>

                  <div
                    data-testid={`home-project-recent-activity-${project.id}`}
                    className="mt-2.5 flex items-center justify-between text-[11px] text-fg-faint"
                  >
                    <span>最近活动</span>
                    <span className="font-mono text-[10px] text-fg-subtle">
                      {formatDate(recentActivity)}
                    </span>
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
            className="flex min-h-[210px] flex-col items-center justify-center gap-1.5 rounded-[6px] border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.24)] bg-transparent hover:border-[rgb(var(--vsub-accent-rgb)/0.4)] transition-colors cursor-pointer text-center p-4"
          >
            <span className="font-serif text-[15px] text-accent-text">
              ＋ 新建项目
            </span>
            <span className="font-sans text-[11.5px] text-fg-subtle">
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
