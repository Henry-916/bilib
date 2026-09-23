import React from 'react';
import type { Conversation, Project } from '@/core/messaging';
import { FolderIcon, MessageSquareIcon } from './icons';

export interface NavTreeProps {
  isCollapsed: boolean;
  projects: Project[];
  loadingProjects?: boolean;
  conversations: Conversation[];
  loadingConversations?: boolean;
  selectedProjectId: string | null;
  selectedConversationId: string | null;
  expandedProjects: Record<string, boolean>;
  projectFormOpen: boolean;
  projectFormElement?: React.ReactNode;
  onNavigateHome: () => void;
  onToggleCollapse: () => void;
  onSelectProject: (projectId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onToggleProjectExpand: (projectId: string) => void;
  onNewConversationForProject: (project: Project) => void;
  onOpenCreateProject: () => void;
  onRefreshProjects: () => void;
  onRefreshConversations: () => void;
  onExpandToProjects?: () => void;
  onExpandToConversations?: () => void;
}

export function NavTree({
  isCollapsed,
  projects,
  loadingProjects = false,
  conversations,
  loadingConversations = false,
  selectedProjectId,
  selectedConversationId,
  expandedProjects,
  projectFormOpen,
  projectFormElement,
  onNavigateHome,
  onToggleCollapse,
  onSelectProject,
  onSelectConversation,
  onToggleProjectExpand,
  onNewConversationForProject,
  onOpenCreateProject,
  onRefreshProjects,
  onRefreshConversations,
  onExpandToProjects,
  onExpandToConversations,
}: NavTreeProps) {
  const canOpenOptions =
    typeof chrome !== 'undefined' && Boolean(chrome.runtime?.openOptionsPage);

  // Unassociated conversations: conversations that do not belong to any project
  const unassociatedConvs = React.useMemo(() => {
    return conversations
      .filter((c) => !Array.isArray(c.projectIds) || c.projectIds.length === 0)
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  }, [conversations]);

  if (isCollapsed) {
    return (
      <aside
        className="flex h-full w-12 shrink-0 flex-col items-center bg-shelf py-3.5 select-none"
        data-testid="nav-rail-collapsed"
        data-collapsed="true"
      >
        <button
          type="button"
          data-testid="toggle-nav-btn"
          aria-label="展开导航栏"
          title="展开导航栏"
          onClick={onToggleCollapse}
          className="flex h-7 w-7 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
        <div className="mt-4 flex flex-col items-center gap-3 w-full">
          <button
            type="button"
            data-testid="nav-collapsed-projects-btn"
            onClick={onExpandToProjects}
            className="relative flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg border-0 bg-transparent cursor-pointer"
            title={`项目列表 (${projects.length})`}
            aria-label={`项目列表 (${projects.length})`}
          >
            <FolderIcon className="h-4 w-4 text-accent" />
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-strong px-1 font-mono text-[9px] font-bold text-fg-muted">
              {projects.length}
            </span>
          </button>
          <button
            type="button"
            data-testid="nav-collapsed-conversations-btn"
            onClick={onExpandToConversations}
            className="relative flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg border-0 bg-transparent cursor-pointer"
            title={`全部会话 (${conversations.length})`}
            aria-label={`全部会话 (${conversations.length})`}
          >
            <MessageSquareIcon className="h-4 w-4 text-accent" />
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-strong px-1 font-mono text-[9px] font-bold text-fg-muted">
              {conversations.length}
            </span>
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className="flex h-full w-[248px] shrink-0 flex-col bg-shelf p-4 pt-4 pb-3.5 box-border select-none overflow-hidden"
    >
      {/* 1. 字标行 */}
      <div className="flex items-center justify-between px-1.5 py-0 shrink-0">
        <button
          type="button"
          data-testid="nav-wordmark-btn"
          onClick={onNavigateHome}
          className="flex items-center gap-2 text-accent cursor-pointer border-0 bg-transparent p-0 text-left"
        >
          <span
            aria-hidden="true"
            className="h-[7px] w-[7px] border border-accent rotate-45 shrink-0"
          />
          <span className="font-serif text-[11.5px] tracking-[0.22em] uppercase text-accent">
            Ex Libris
          </span>
          <span className="font-serif text-xs text-fg-subtle tracking-[0.02em]">
            工作区
          </span>
        </button>
        <button
          type="button"
          data-testid="toggle-nav-btn"
          aria-label="折叠导航栏"
          title="折叠导航栏"
          onClick={onToggleCollapse}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      </div>

      {/* 2. 项目区 */}
      <section data-testid="nav-projects-section" className="mt-6 flex flex-col min-h-0 max-h-[55%]">
        <div className="flex items-center justify-between px-1.5 shrink-0">
          <span className="font-serif text-xs text-fg-subtle tracking-[0.02em]">项目</span>
          <div className="flex items-center">
            <button
              type="button"
              data-testid="open-create-project-btn"
              aria-label="新建项目"
              title="新建项目"
              onClick={onOpenCreateProject}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="刷新项目列表"
              title="刷新项目列表"
              onClick={onRefreshProjects}
              disabled={loadingProjects}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer disabled:opacity-50"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={loadingProjects ? 'animate-spin' : ''}
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
                <path d="M21 3v5h-5" />
              </svg>
            </button>
          </div>
        </div>

        {/* Create project form if open */}
        {projectFormOpen && projectFormElement}

        {/* Loading projects */}
        {loadingProjects && projects.length === 0 ? (
          <div className="py-3 text-center text-xs text-fg-subtle">
            正在加载项目…
          </div>
        ) : projects.length === 0 ? (
          <div data-testid="projects-empty-state" className="p-3 text-center text-xs text-fg-subtle">
            <p>暂无知识库项目</p>
            {!projectFormOpen && (
              <button
                type="button"
                data-testid="empty-create-project-btn"
                onClick={onOpenCreateProject}
                className="mt-2 inline-flex items-center gap-1 rounded bg-accent-soft px-2.5 py-1 text-xs text-accent-text hover:text-fg transition-colors cursor-pointer border-0"
              >
                <span>新建项目</span>
              </button>
            )}
          </div>
        ) : (
          <nav aria-label="项目" className="mt-0.5 flex flex-col gap-[1px] min-h-0 overflow-y-auto">
            {projects.map((project) => {
              const isProjectSelected = selectedProjectId === project.id;
              const isExpanded = expandedProjects[project.id] ?? true;
              const projectConvs = conversations
                .filter(
                  (c) =>
                    Array.isArray(c.projectIds) && c.projectIds.includes(project.id),
                )
                .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

              return (
                <div key={project.id} className="flex flex-col">
                  {/* Project row */}
                  <div
                    className={`flex items-center gap-1.5 h-8 px-2 pl-1.5 rounded transition-colors ${
                      isProjectSelected
                        ? 'bg-accent-soft text-fg shadow-[inset_1px_0_0_0_var(--vsub-accent)]'
                        : 'text-fg-body hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`project-nav-toggle-${project.id}`}
                      aria-label={
                        isExpanded
                          ? `折叠「${project.name}」`
                          : `展开「${project.name}」`
                      }
                      title={isExpanded ? '折叠' : '展开'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleProjectExpand(project.id);
                      }}
                      className="flex h-5 w-5 shrink-0 items-center justify-center text-fg-faint hover:text-fg cursor-pointer bg-transparent border-0 p-0"
                    >
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`transition-transform duration-150 ${
                          isExpanded ? 'rotate-0' : '-rotate-90'
                        }`}
                        aria-hidden="true"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      data-testid={`project-nav-item-${project.id}`}
                      data-selected={isProjectSelected ? 'true' : undefined}
                      aria-current={isProjectSelected ? 'page' : undefined}
                      title={project.name}
                      onClick={() => onSelectProject(project.id)}
                      className="flex flex-1 min-w-0 items-center justify-between gap-1 text-left bg-transparent border-0 p-0 cursor-pointer text-inherit"
                    >
                      <span className="font-serif text-[13.5px] tracking-[0.02em] truncate flex-1 min-w-0">
                        {project.name}
                      </span>
                      <span className="font-mono text-[10px] text-fg-subtle shrink-0">
                        {projectConvs.length}
                      </span>
                    </button>
                  </div>

                  {/* Sub-conversations if expanded */}
                  {isExpanded && (
                    <div
                      data-testid="nav-conversations-section"
                      className="flex flex-col gap-[1px]"
                    >
                      {projectConvs.map((conv) => {
                        const isConvSelected = selectedConversationId === conv.id;
                        return (
                          <button
                            key={conv.id}
                            type="button"
                            data-testid={`conversation-nav-item-${conv.id}`}
                            data-project-id={project.id}
                            data-project-conversation-id={`${project.id}-${conv.id}`}
                            onClick={() => onSelectConversation(conv.id)}
                            className={`flex items-center gap-2 h-7 px-2 pl-6 rounded text-left transition-colors cursor-pointer bg-transparent border-0 font-sans text-[12.5px] ${
                              isConvSelected
                                ? 'bg-accent-soft text-fg'
                                : 'text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] hover:text-fg'
                            }`}
                          >
                            <i
                              aria-hidden="true"
                              className={`inline-block h-1 w-1 shrink-0 rotate-45 not-italic box-border ${
                                isConvSelected
                                  ? 'bg-accent border-0'
                                  : 'border border-[var(--vsub-fg-faint)] bg-transparent'
                              }`}
                            />
                            <span className="font-serif text-[12.5px] tracking-[0.02em] truncate flex-1 min-w-0">
                              {conv.title || '未命名会话'}
                            </span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        data-testid={`project-new-conversation-${project.id}`}
                        onClick={() => onNewConversationForProject(project)}
                        className="flex items-center gap-1.5 h-[26px] px-2 pl-[22px] rounded text-left font-serif tracking-[0.02em] text-xs text-fg-faint hover:text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] transition-colors cursor-pointer bg-transparent border-0"
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                        <span>新会话</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Bottom ＋ 新建项目 row */}
            <button
              type="button"
              data-testid="nav-create-project-row"
              onClick={onOpenCreateProject}
              className="flex items-center gap-1.5 h-8 px-2 pl-1.5 rounded font-sans text-[12.5px] text-fg-faint hover:text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] transition-colors cursor-pointer bg-transparent border-0 text-left shrink-0"
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>＋ 新建项目</span>
            </button>
          </nav>
        )}
      </section>

      {/* 3. 最近区 */}
      <div className="flex items-center justify-between mt-5 px-1.5 shrink-0">
        <span className="font-serif text-xs text-fg-subtle tracking-[0.02em]">最近</span>
        <button
          type="button"
          aria-label="刷新会话列表"
          title="刷新会话列表"
          onClick={onRefreshConversations}
          disabled={loadingConversations}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer disabled:opacity-50"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={loadingConversations ? 'animate-spin' : ''}
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
        </button>
      </div>

      <nav
        aria-label="最近的会话"
        className="mt-0.5 flex-1 min-h-0 overflow-y-auto flex flex-col gap-[1px]"
      >
        {unassociatedConvs.length === 0 ? (
          <div className="p-2 text-center text-xs text-fg-subtle">
            暂无最近会话
          </div>
        ) : (
          unassociatedConvs.map((conv) => {
            const isConvSelected = selectedConversationId === conv.id;
            return (
              <button
                key={conv.id}
                type="button"
                data-testid={`conversation-nav-item-${conv.id}`}
                title={conv.title || '未命名会话'}
                onClick={() => onSelectConversation(conv.id)}
                className={`flex items-center h-[30px] px-2 pl-1.5 rounded text-left transition-colors cursor-pointer bg-transparent border-0 ${
                  isConvSelected
                    ? 'bg-accent-soft text-fg'
                    : 'text-fg-body hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] hover:text-fg'
                }`}
              >
                <span className="font-serif text-[13px] tracking-[0.02em] truncate flex-1 min-w-0">
                  {conv.title || '未命名会话'}
                </span>
              </button>
            );
          })
        )}
      </nav>

      {/* 4. 底部设置 */}
      {canOpenOptions && (
        <button
          type="button"
          data-testid="nav-options-btn"
          aria-label="设置"
          onClick={() => void chrome.runtime.openOptionsPage()}
          className="mt-1 flex items-center gap-2 h-8 px-2 rounded font-serif tracking-[0.02em] text-[12.5px] text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] hover:text-fg transition-colors cursor-pointer bg-transparent border-0 text-left shrink-0"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
          <span>设置</span>
        </button>
      )}
    </aside>
  );
}
