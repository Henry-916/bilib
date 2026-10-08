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
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';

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

  return (
    <div
      data-testid="workspace-home"
      data-test-alias="empty-detail-placeholder"
      className="flex-1 min-h-0 overflow-y-auto px-10 pt-11 pb-10"
    >
      <div data-testid="empty-detail-placeholder" className="sr-only" aria-hidden="true" />

      <h1 className="font-serif text-[30px] font-normal leading-[1.3] text-fg">工作区</h1>

      <section
        data-testid="home-my-projects-section"
        className="mt-8 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4"
      >
        {projects.map((project) => {
          const sourceCount = projectDetails[project.id]?.sources.length ?? 0;
          const conversationCount = conversationCountByProject[project.id] ?? 0;
          return (
            <button
              key={project.id}
              type="button"
              data-testid={`home-project-card-${project.id}`}
              onClick={() => onNavigate({ type: 'project', id: project.id })}
              className="flex min-h-[168px] flex-col rounded-[20px] bg-surface p-6 text-left text-inherit transition-colors hover:bg-surface-hover cursor-pointer"
            >
              <span
                aria-hidden="true"
                className="font-serif text-[26px] leading-none text-accent-text"
              >
                {Array.from(project.name.trim())[0] ?? '·'}
              </span>
              <div className="flex-1 min-h-[20px]" />
              <h3
                data-testid={`home-project-title-${project.id}`}
                className="font-serif text-[18px] leading-[1.35] text-fg font-normal truncate w-full"
              >
                {project.name}
              </h3>
              <span
                data-testid={`home-project-stats-${project.id}`}
                className="mt-1.5 text-[12.5px] text-fg-subtle"
              >
                <span data-testid={`home-project-sources-count-${project.id}`}>
                  {`${sourceCount} 个来源`}
                </span>
                <span className="mx-1">·</span>
                <span data-testid={`home-project-conversations-count-${project.id}`}>
                  {`${conversationCount} 段会话`}
                </span>
              </span>
            </button>
          );
        })}

        <button
          type="button"
          data-testid="home-create-project-card"
          onClick={onCreateProject}
          className="flex min-h-[168px] flex-col items-center justify-center gap-2 rounded-[20px] border border-dashed border-[rgb(var(--vsub-accent-rgb)/0.24)] bg-transparent p-6 text-center transition-colors hover:border-[rgb(var(--vsub-accent-rgb)/0.4)] hover:bg-surface cursor-pointer"
        >
          <span aria-hidden="true" className="text-[26px] leading-none text-accent-text">＋</span>
          <span className="font-serif text-[14px] text-fg-muted">新建项目</span>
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
      </section>
    </div>
  );
}
