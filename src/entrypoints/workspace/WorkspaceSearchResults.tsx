import React from 'react';
import type {
  WorkspaceSearchKnowledgeHit,
  WorkspaceSearchProjectRef,
  WorkspaceSearchSourceHit,
} from '@/core/messaging';
import { formatReferenceRange, getReferenceNavigationUrl } from '@/entrypoints/sidepanel/ReferenceList';
import { XIcon } from '@/entrypoints/sidepanel/icons';
import { ExternalLinkIcon, RefreshIcon } from './icons';
import type { WorkspaceSearchState } from './useWorkspaceSearch';

export interface SourceContextChooser {
  sourceId: string;
  title: string;
  projects: WorkspaceSearchProjectRef[];
}

function escapeRegExp(string: string): string {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function highlightText(text: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed || !text) return text;

  try {
    const escaped = escapeRegExp(trimmed);
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(regex);
    if (parts.length <= 1) return text;

    return parts.map((part, index) => {
      if (part.toLowerCase() === trimmed.toLowerCase()) {
        return (
          <span
            key={index}
            data-testid="search-highlight"
            style={{
              color: 'var(--vsub-highlight)',
              boxShadow: 'inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / 0.6)',
            }}
          >
            {part}
          </span>
        );
      }
      return part;
    });
  } catch {
    return text;
  }
}

function Section({
  testId,
  title,
  count,
  emptyText,
  children,
}: {
  testId: string;
  title: string;
  count: number;
  emptyText: string;
  children?: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className="mt-7">
      <div className="flex items-baseline gap-2">
        <h3 className="font-sans text-[13px] font-semibold text-fg-body m-0">{title}</h3>
        <span className="font-mono text-[10px] text-fg-subtle">{count}</span>
      </div>
      {count === 0 ? (
        <div className="mt-2 flex flex-col gap-0.5">
          <div className="font-sans py-1.5 text-[12.5px] text-fg-faint">{emptyText}</div>
        </div>
      ) : (
        <ul className="mt-2 flex flex-col gap-0.5 list-none p-0 m-0">{children}</ul>
      )}
    </section>
  );
}

function ProjectChips({ projects }: { projects: WorkspaceSearchProjectRef[] }) {
  if (projects.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {projects.map((project) => (
        <span
          key={project.id}
          className="inline-flex items-center h-[19px] px-1.5 rounded-[3px] bg-[rgb(var(--vsub-accent-rgb)/0.08)] text-accent-text font-sans text-[11px]"
        >
          {project.name}
        </span>
      ))}
    </span>
  );
}

export function WorkspaceSearchResults({
  state,
  busy,
  notice,
  chooser,
  onClose,
  onOpenProject,
  onOpenConversation,
  onOpenSource,
  onOpenKnowledge,
  onChooseSourceProject,
  onCancelChooser,
}: {
  state: WorkspaceSearchState;
  busy: boolean;
  notice: string | null;
  chooser: SourceContextChooser | null;
  onClose: () => void;
  onOpenProject: (projectId: string) => void;
  onOpenConversation: (conversationId: string) => void;
  onOpenSource: (source: Pick<WorkspaceSearchSourceHit, 'id' | 'title'>) => void;
  onOpenKnowledge: (hit: WorkspaceSearchKnowledgeHit) => void;
  onChooseSourceProject: (projectId: string) => void;
  onCancelChooser: () => void;
}) {
  const { results } = state;
  const totalCount = results
    ? results.projects.length + results.sources.length + results.conversations.length + results.knowledge.length
    : 0;

  return (
    <div className="max-w-[760px] mx-auto space-y-6" data-testid="workspace-search-panel">
      {/* Search Header */}
      <div className="flex items-end justify-between gap-4">
        <div>
          <span className="font-serif text-[10px] tracking-[0.22em] uppercase text-accent-label">Search</span>
          <h2 className="font-serif font-normal text-[24px] text-fg m-0 mt-2.5">
            {`搜索「${state.query}」`}
          </h2>
        </div>
        <div className="flex items-center gap-3">
          {state.status === 'results' && results && (
            <span data-testid="workspace-search-total" className="font-mono text-[10px] text-fg-subtle">
              {totalCount} 条结果
            </span>
          )}
          <button
            type="button"
            data-testid="workspace-search-close"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded border-0 bg-transparent text-fg-muted hover:text-fg font-sans text-[12.5px] cursor-pointer hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] transition-colors"
            title="关闭搜索"
          >
            <XIcon className="h-3 w-3" />
            <span>关闭搜索</span>
          </button>
        </div>
      </div>

      {notice && (
        <p
          data-testid="workspace-search-notice"
          role="alert"
          className="rounded bg-[rgb(var(--vsub-warn-rgb)/0.1)] px-3 py-2 text-[11px] text-warn"
        >
          {notice}
        </p>
      )}

      {chooser && (
        <div
          data-testid="workspace-search-source-chooser"
          className="space-y-2 rounded border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-[rgb(var(--vsub-accent-rgb)/0.06)] p-3"
        >
          <p className="text-xs text-fg-body font-sans">
            {`「${chooser.title}」属于多个项目，请选择在哪个项目中查看：`}
          </p>
          <div className="flex flex-wrap gap-2">
            {chooser.projects.map((project) => (
              <button
                key={project.id}
                type="button"
                data-testid={`workspace-search-choose-${project.id}`}
                disabled={busy}
                onClick={() => onChooseSourceProject(project.id)}
                className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50 transition-colors border-0 cursor-pointer"
              >
                {project.name}
              </button>
            ))}
            <button
              type="button"
              data-testid="workspace-search-choose-cancel"
              onClick={onCancelChooser}
              className="rounded px-2.5 py-1 text-[11px] text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors border-0 bg-transparent cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {state.status === 'loading' && (
        <p data-testid="workspace-search-loading" className="flex items-center gap-1.5 text-xs text-fg-subtle font-sans">
          <RefreshIcon className="h-3.5 w-3.5 animate-spin text-accent" />
          <span>正在搜索…</span>
        </p>
      )}
      {state.status === 'empty' && (
        <p data-testid="workspace-search-empty" className="text-xs text-fg-subtle font-sans">
          没有找到匹配的项目、来源、会话或知识。
        </p>
      )}
      {state.status === 'error' && (
        <p
          data-testid="workspace-search-error"
          role="alert"
          className="rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] px-3 py-2 text-xs text-danger font-sans"
        >
          {`搜索失败：${state.error ?? '未知错误'}`}
        </p>
      )}

      {state.status === 'results' && results && (
        <div data-testid="workspace-search-results" className="space-y-2">
          <Section
            testId="workspace-search-projects"
            title="项目"
            count={results.projects.length}
            emptyText="没有名字或描述匹配的项目"
          >
            {results.projects.map((project) => (
              <li key={project.id} className="list-none">
                <button
                  type="button"
                  data-testid={`ws-project-${project.id}`}
                  disabled={busy}
                  onClick={() => onOpenProject(project.id)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2.5 -mx-3 rounded border-0 bg-transparent text-left transition-colors hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] cursor-pointer disabled:opacity-60 text-inherit"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-sans text-[13.5px] text-fg">
                      {highlightText(project.name, state.query)}
                    </span>
                    {project.description && (
                      <span className="block truncate font-sans text-[11px] text-fg-subtle mt-0.5">
                        {highlightText(project.description, state.query)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section
            testId="workspace-search-sources"
            title="来源"
            count={results.sources.length}
            emptyText="没有标题或网址匹配的来源"
          >
            {results.sources.map((source) => (
              <li key={source.id} className="list-none">
                <button
                  type="button"
                  data-testid={`ws-source-${source.id}`}
                  disabled={busy}
                  onClick={() => onOpenSource(source)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2.5 -mx-3 rounded border-0 bg-transparent text-left transition-colors hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] cursor-pointer disabled:opacity-60 text-inherit"
                >
                  <span className="min-w-0 flex-1 flex items-center justify-between gap-3">
                    <span className="truncate font-serif tracking-[0.02em] text-[13.5px] text-fg">
                      {highlightText(source.title, state.query)}
                    </span>
                    <span data-testid={`ws-source-projects-${source.id}`} className="shrink-0">
                      <ProjectChips projects={source.projects} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section
            testId="workspace-search-conversations"
            title="会话"
            count={results.conversations.length}
            emptyText="没有标题匹配的会话"
          >
            {results.conversations.map((conversation) => (
              <li key={conversation.id} className="list-none">
                <button
                  type="button"
                  data-testid={`ws-conversation-${conversation.id}`}
                  disabled={busy}
                  onClick={() => onOpenConversation(conversation.id)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2.5 -mx-3 rounded border-0 bg-transparent text-left transition-colors hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] cursor-pointer disabled:opacity-60 text-inherit"
                >
                  <span className="min-w-0 flex-1 flex items-center justify-between gap-3">
                    <span className="truncate font-serif text-[14.5px] text-fg">
                      {highlightText(conversation.title, state.query)}
                    </span>
                    <span className="shrink-0">
                      <ProjectChips projects={conversation.projects} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section
            testId="workspace-search-knowledge"
            title="知识"
            count={results.knowledge.length}
            emptyText="没有内容匹配的知识片段"
          >
            {results.knowledge.map((hit) => {
              const range = formatReferenceRange(hit.reference.fromMs, hit.reference.toMs);
              const canOpen = getReferenceNavigationUrl(hit.reference) !== null;
              return (
                <li
                  key={hit.chunkId}
                  data-testid={`ws-knowledge-${hit.chunkId}`}
                  className="px-3 py-3 -mx-3 rounded hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] transition-colors list-none"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        data-testid={`ws-knowledge-source-${hit.chunkId}`}
                        disabled={busy}
                        onClick={() => onOpenSource({ id: hit.sourceId, title: hit.sourceTitle })}
                        className="truncate text-left font-serif tracking-[0.02em] text-[12.5px] text-fg-muted hover:text-fg transition-colors border-0 bg-transparent cursor-pointer p-0"
                        title="在项目中查看该来源"
                      >
                        {hit.sourceTitle}
                      </button>
                      <ProjectChips projects={hit.projects} />
                    </span>
                    <button
                      type="button"
                      data-testid={`ws-knowledge-open-${hit.chunkId}`}
                      disabled={busy || !canOpen}
                      onClick={() => onOpenKnowledge(hit)}
                      title="在视频里打开这一段"
                      className="shrink-0 inline-flex items-center gap-1.5 h-[22px] px-2 rounded-[3px] border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-[rgb(var(--vsub-accent-rgb)/0.08)] font-mono text-[10.5px] text-accent-text hover:bg-[rgb(var(--vsub-accent-rgb)/0.14)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <span>✦ {range ?? '打开'}</span>
                      <ExternalLinkIcon className="h-2.5 w-2.5" />
                    </button>
                  </div>
                  <p
                    lang="en"
                    className="font-serif italic text-[14px] leading-[1.65] text-fg-quiet m-0 mt-2 break-words"
                  >
                    {highlightText(hit.content, state.query)}
                  </p>
                </li>
              );
            })}
          </Section>
        </div>
      )}
    </div>
  );
}
