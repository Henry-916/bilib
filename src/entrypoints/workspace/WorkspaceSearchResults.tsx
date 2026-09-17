import type {
  WorkspaceSearchKnowledgeHit,
  WorkspaceSearchProjectRef,
  WorkspaceSearchSourceHit,
} from '@/core/messaging';
import { formatReferenceRange, getReferenceNavigationUrl } from '@/entrypoints/sidepanel/ReferenceList';
import { XIcon } from '@/entrypoints/sidepanel/icons';
import { ExternalLinkIcon, FolderIcon, MessageSquareIcon, RefreshIcon, VideoIcon } from './icons';
import type { WorkspaceSearchState } from './useWorkspaceSearch';

export interface SourceContextChooser {
  sourceId: string;
  title: string;
  projects: WorkspaceSearchProjectRef[];
}

function Section({ testId, title, count, children }: { testId: string; title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <section data-testid={testId} className="space-y-1.5">
      <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
        {title} <span className="font-normal text-neutral-400">({count})</span>
      </h3>
      <ul className="space-y-1">{children}</ul>
    </section>
  );
}

const rowClass =
  'flex w-full items-start gap-2 rounded-lg border border-neutral-200/70 px-3 py-2 text-left text-xs transition hover:border-blue-300 hover:bg-blue-50/40 disabled:opacity-60 dark:border-neutral-800 dark:hover:border-blue-900 dark:hover:bg-blue-950/20';

function ProjectChips({ projects }: { projects: WorkspaceSearchProjectRef[] }) {
  if (projects.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {projects.map((project) => (
        <span
          key={project.id}
          className="rounded bg-blue-50 px-1 py-0.5 text-[10px] text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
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
  return (
    <div className="max-w-4xl space-y-4" data-testid="workspace-search-panel">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          {`搜索「${state.query}」`}
        </h2>
        <button
          type="button"
          data-testid="workspace-search-close"
          onClick={onClose}
          className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
          title="关闭搜索"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>

      {notice && (
        <p
          data-testid="workspace-search-notice"
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {notice}
        </p>
      )}

      {chooser && (
        <div
          data-testid="workspace-search-source-chooser"
          className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3 dark:border-blue-900/60 dark:bg-blue-950/20"
        >
          <p className="text-xs text-neutral-700 dark:text-neutral-200">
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
                className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {project.name}
              </button>
            ))}
            <button
              type="button"
              data-testid="workspace-search-choose-cancel"
              onClick={onCancelChooser}
              className="rounded-md px-2.5 py-1 text-[11px] text-neutral-600 hover:bg-neutral-200/60 dark:text-neutral-300"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {state.status === 'loading' && (
        <p data-testid="workspace-search-loading" className="flex items-center gap-1.5 text-xs text-neutral-500">
          <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
          <span>正在搜索…</span>
        </p>
      )}
      {state.status === 'empty' && (
        <p data-testid="workspace-search-empty" className="text-xs text-neutral-500">
          没有找到匹配的项目、来源、会话或知识。
        </p>
      )}
      {state.status === 'error' && (
        <p
          data-testid="workspace-search-error"
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          {`搜索失败：${state.error ?? '未知错误'}`}
        </p>
      )}

      {state.status === 'results' && results && (
        <div data-testid="workspace-search-results" className="space-y-4">
          <Section testId="workspace-search-projects" title="项目" count={results.projects.length}>
            {results.projects.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  data-testid={`ws-project-${project.id}`}
                  disabled={busy}
                  onClick={() => onOpenProject(project.id)}
                  className={rowClass}
                >
                  <FolderIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-neutral-800 dark:text-neutral-200">{project.name}</span>
                    {project.description && (
                      <span className="block truncate text-[11px] text-neutral-500">{project.description}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section testId="workspace-search-sources" title="来源" count={results.sources.length}>
            {results.sources.map((source) => (
              <li key={source.id}>
                <button
                  type="button"
                  data-testid={`ws-source-${source.id}`}
                  disabled={busy}
                  onClick={() => onOpenSource(source)}
                  className={rowClass}
                >
                  <VideoIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-500" />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate font-medium text-neutral-800 dark:text-neutral-200">{source.title}</span>
                    <span data-testid={`ws-source-projects-${source.id}`} className="block">
                      <ProjectChips projects={source.projects} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section testId="workspace-search-conversations" title="会话" count={results.conversations.length}>
            {results.conversations.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  data-testid={`ws-conversation-${conversation.id}`}
                  disabled={busy}
                  onClick={() => onOpenConversation(conversation.id)}
                  className={rowClass}
                >
                  <MessageSquareIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-500" />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate font-medium text-neutral-800 dark:text-neutral-200">{conversation.title}</span>
                    <ProjectChips projects={conversation.projects} />
                  </span>
                </button>
              </li>
            ))}
          </Section>

          <Section testId="workspace-search-knowledge" title="知识" count={results.knowledge.length}>
            {results.knowledge.map((hit) => {
              const range = formatReferenceRange(hit.reference.fromMs, hit.reference.toMs);
              const canOpen = getReferenceNavigationUrl(hit.reference) !== null;
              return (
                <li
                  key={hit.chunkId}
                  data-testid={`ws-knowledge-${hit.chunkId}`}
                  className="space-y-1 rounded-lg border border-neutral-200/70 px-3 py-2 dark:border-neutral-800"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      data-testid={`ws-knowledge-source-${hit.chunkId}`}
                      disabled={busy}
                      onClick={() => onOpenSource({ id: hit.sourceId, title: hit.sourceTitle })}
                      className="min-w-0 truncate text-left text-[11px] font-semibold text-neutral-700 hover:text-blue-600 dark:text-neutral-200"
                      title="在项目中查看该来源"
                    >
                      {hit.sourceTitle}
                    </button>
                    <button
                      type="button"
                      data-testid={`ws-knowledge-open-${hit.chunkId}`}
                      disabled={busy || !canOpen}
                      onClick={() => onOpenKnowledge(hit)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      <ExternalLinkIcon className="h-2.5 w-2.5" />
                      <span>{range ?? '打开'}</span>
                    </button>
                  </div>
                  <ProjectChips projects={hit.projects} />
                  <p className="line-clamp-3 whitespace-pre-wrap break-words text-[11px] text-neutral-600 dark:text-neutral-300">
                    {hit.content}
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
