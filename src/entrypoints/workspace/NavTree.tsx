import React from 'react';
import { BrandMark } from '@/ui/components/BrandMark';
import { useArrivals } from '@/ui/motion';
import { ConversationRenameField, ConversationRowMenu } from './ConversationRowMenu';
import type { Conversation, Project } from '@/core/messaging';

export interface NavTreeProps {
  projects: Project[];
  loadingProjects?: boolean;
  conversations: Conversation[];
  loadingConversations?: boolean;
  /** Lists count as loaded; anything that shows up afterwards plays an arrival. */
  projectsReady?: boolean;
  conversationsReady?: boolean;
  selectedProjectId: string | null;
  selectedConversationId: string | null;
  expandedProjects: Record<string, boolean>;
  onNavigateHome: () => void;
  onSelectProject: (projectId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onToggleProjectExpand: (projectId: string) => void;
  onNewConversationForProject: (project: Project) => void;
  onNewConversation?: () => void;
  onOpenCreateProject: () => void;
  /** 重命名 / 删除 from a conversation row's ⋯ menu; rows get no menu without them. */
  onRenameConversation?: (conversationId: string, title: string) => Promise<boolean>;
  onDeleteConversation?: (conversationId: string) => Promise<void>;
}

export function NavTree({
  projects,
  loadingProjects = false,
  conversations,
  loadingConversations = false,
  projectsReady = false,
  conversationsReady = false,
  selectedProjectId,
  selectedConversationId,
  expandedProjects,
  onNavigateHome,
  onSelectProject,
  onSelectConversation,
  onToggleProjectExpand,
  onNewConversationForProject,
  onNewConversation,
  onOpenCreateProject,
  onRenameConversation,
  onDeleteConversation,
}: NavTreeProps) {
  // Keyed by row (section + conversation), so only the row whose ⋯ was used
  // turns into a rename field.
  const [renamingRowKey, setRenamingRowKey] = React.useState<string | null>(null);

  /** The ⋯ menu for one conversation row (hidden while that row is renaming). */
  const renderRowMenu = (rowKey: string, conv: Conversation, isSelected: boolean) =>
    onRenameConversation && onDeleteConversation && renamingRowKey !== rowKey ? (
      <ConversationRowMenu
        conversationId={conv.id}
        title={conv.title || '未命名会话'}
        alwaysVisible={isSelected}
        onRename={() => setRenamingRowKey(rowKey)}
        onDelete={() => onDeleteConversation(conv.id)}
      />
    ) : null;
  /** The in-place rename field that stands in for a row's title. */
  const renderRenameField = (rowKey: string, conv: Conversation, className: string) =>
    onRenameConversation && renamingRowKey === rowKey ? (
      <ConversationRenameField
        initialTitle={conv.title || ''}
        className={className}
        onCancel={() => setRenamingRowKey(null)}
        onSubmit={async (title) => {
          const ok = await onRenameConversation(conv.id, title);
          if (ok) setRenamingRowKey(null);
          return ok;
        }}
      />
    ) : null;

  const canOpenOptions =
    typeof chrome !== 'undefined' && Boolean(chrome.runtime?.openOptionsPage);

  // A conversation shows up here once its first answer lands (drafts never do),
  // a project once it is created: both glow in and wipe their title open.
  const freshConversations = useArrivals(
    React.useMemo(() => conversations.map((c) => c.id), [conversations]),
    conversationsReady,
  );
  const freshProjects = useArrivals(
    React.useMemo(() => projects.map((p) => p.id), [projects]),
    projectsReady,
  );

  // Unassociated conversations: conversations that do not belong to any project
  const unassociatedConvs = React.useMemo(() => {
    return conversations
      .filter((c) => !Array.isArray(c.projectIds) || c.projectIds.length === 0)
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  }, [conversations]);

  return (
    <aside
      className="flex h-full w-full flex-col bg-shelf p-4 pt-[18px] pb-3.5 box-border select-none overflow-hidden"
    >
      {/* 1. 开关位 + 字标行 */}
      <div className="flex items-center gap-1.5 py-0 shrink-0">
        {/* The pane's toggle sits over this slot. */}
        <span aria-hidden="true" className="h-8 w-8 shrink-0" />
        <button
          type="button"
          data-testid="nav-wordmark-btn"
          onClick={onNavigateHome}
          className="flex items-center gap-2 text-accent cursor-pointer border-0 bg-transparent p-0 text-left"
        >
          <BrandMark className="h-4 w-4" />
          <span className="font-serif text-[11.5px] tracking-[0.22em] uppercase text-accent">
            Bilib
          </span>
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
          </div>
        </div>

        {/* Loading projects */}
        {loadingProjects && projects.length === 0 ? (
          <div className="py-3 text-center text-xs text-fg-subtle">
            正在加载项目…
          </div>
        ) : projects.length === 0 ? (
          <div data-testid="projects-empty-state" className="p-3 text-center text-xs text-fg-subtle">
            <p>还没有项目</p>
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
                    className={`group flex items-center gap-1.5 h-8 px-2 pl-1.5 pr-1 rounded transition-colors ${
                      isProjectSelected
                        ? 'bg-accent-soft text-fg shadow-[inset_1px_0_0_0_var(--vsub-accent)]'
                        : 'text-fg-body hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]'
                    }${freshProjects.has(project.id) ? ' fresh-arrival' : ''}`}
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
                      className="flex flex-1 min-w-0 items-center text-left bg-transparent border-0 p-0 cursor-pointer text-inherit"
                    >
                      <span
                        className={`font-serif text-[13.5px] tracking-[0.02em] truncate flex-1 min-w-0${
                          freshProjects.has(project.id) ? ' title-reveal' : ''
                        }`}
                      >
                        {project.name}
                      </span>
                    </button>
                    {/* ＋ new conversation in this project — always visible on every project row */}
                    <button
                      type="button"
                      data-testid={`project-new-conversation-${project.id}`}
                      aria-label={`在「${project.name}」里新建会话`}
                      title="新会话"
                      onClick={(e) => {
                        e?.stopPropagation?.();
                        onNewConversationForProject(project);
                      }}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.12)] hover:text-fg transition-colors cursor-pointer"
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M12 5v14M5 12h14" />
                      </svg>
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
                          <div key={conv.id} className="group relative">
                          {renderRenameField(`${project.id}:${conv.id}`, conv, 'h-7 pl-5 pr-1') ?? (
                          <button
                            type="button"
                            data-testid={`conversation-nav-item-${conv.id}`}
                            data-project-id={project.id}
                            data-project-conversation-id={`${project.id}-${conv.id}`}
                            onClick={() => onSelectConversation(conv.id)}
                            className={`flex w-full items-center gap-2 h-7 px-2 pl-6 pr-8 rounded text-left transition-colors cursor-pointer bg-transparent border-0 font-sans text-[12.5px] ${
                              isConvSelected
                                ? 'bg-accent-soft text-fg'
                                : 'text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] hover:text-fg'
                            }${freshConversations.has(conv.id) ? ' fresh-arrival' : ''}`}
                          >
                            <i
                              aria-hidden="true"
                              className={`inline-block h-1 w-1 shrink-0 rotate-45 not-italic box-border ${
                                isConvSelected
                                  ? 'bg-accent border-0'
                                  : 'border border-[var(--vsub-fg-faint)] bg-transparent'
                              }`}
                            />
                            <span
                              className={`font-serif text-[12.5px] tracking-[0.02em] truncate flex-1 min-w-0${
                                freshConversations.has(conv.id) ? ' title-reveal' : ''
                              }`}
                            >
                              {conv.title || '未命名会话'}
                            </span>
                          </button>
                          )}
                          {renderRowMenu(`${project.id}:${conv.id}`, conv, isConvSelected)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        )}
      </section>

      {/* 3. 最近区 */}
      <div className="flex items-center justify-between mt-5 px-1.5 shrink-0">
        <span className="font-serif text-xs text-fg-subtle tracking-[0.02em]">最近</span>
        <div className="flex items-center">
        {onNewConversation && (
          <button
            type="button"
            data-testid="nav-new-conversation-btn"
            aria-label="新建会话"
            title="新建会话（不关联项目）"
            onClick={onNewConversation}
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
        )}
        </div>
      </div>

      <nav
        aria-label="最近的会话"
        className="mt-0.5 flex-1 min-h-0 overflow-y-auto flex flex-col gap-[1px]"
      >
        {unassociatedConvs.length === 0 ? null : (
          unassociatedConvs.map((conv) => {
            const isConvSelected = selectedConversationId === conv.id;
            return (
              <div key={conv.id} className="group relative">
              {renderRenameField(`recent:${conv.id}`, conv, 'h-[30px] pr-1') ?? (
              <button
                type="button"
                data-testid={`conversation-nav-item-${conv.id}`}
                title={conv.title || '未命名会话'}
                onClick={() => onSelectConversation(conv.id)}
                className={`flex w-full items-center h-[30px] px-2 pl-1.5 pr-8 rounded text-left transition-colors cursor-pointer bg-transparent border-0 ${
                  isConvSelected
                    ? 'bg-accent-soft text-fg'
                    : 'text-fg-body hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)] hover:text-fg'
                }${freshConversations.has(conv.id) ? ' fresh-arrival' : ''}`}
              >
                <span
                  className={`font-serif text-[13px] tracking-[0.02em] truncate flex-1 min-w-0${
                    freshConversations.has(conv.id) ? ' title-reveal' : ''
                  }`}
                >
                  {conv.title || '未命名会话'}
                </span>
              </button>
              )}
              {renderRowMenu(`recent:${conv.id}`, conv, isConvSelected)}
              </div>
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
