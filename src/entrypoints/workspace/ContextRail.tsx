import React, { useState } from 'react';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
import { StatusDot } from '@/ui/components/StatusDot';
import { SectionHeader } from '@/ui/components/SectionHeader';
import { ConfirmAction } from './ConfirmAction';
import { SourceKnowledgeStatusView } from './SourceKnowledge';
import { ProjectImportJobPanel } from './ProjectImportJobPanel';
import type { useProjectKnowledgeStatus } from './useProjectKnowledgeStatus';
import type { useProjectImportJob } from './useProjectImportJob';
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  VideoIcon,
} from './icons';
import { EditIcon, SettingsIcon } from '@/entrypoints/sidepanel/icons';

export interface ContextRailProps {
  projects: Project[];
  loadingProjects?: boolean;
  selectedConversation: Conversation | null;
  focusedProjectId: string | null;
  onSelectFocusedProject: (projectId: string) => void;
  sources: Source[];
  loadingSources: boolean;
  sourcesError: string | null;
  onRefreshSources: () => void;
  knowledge: ReturnType<typeof useProjectKnowledgeStatus>;
  importJob: ReturnType<typeof useProjectImportJob>;
  isStreaming: boolean;
  onToggleProjectScope: (projectId: string, nextChecked: boolean) => Promise<void> | void;
  scopeActionError?: string | null;
  onUpdateProject?: (projectId: string, name: string, description: string) => Promise<boolean> | void;
  onDeleteProject?: (projectId: string) => Promise<void> | void;
  onRemoveSource?: (sourceId: string) => Promise<void> | void;
  selectedSourceId?: string | null;
  onSelectSource?: (sourceId: string) => void;
  onCreateProject?: () => void;
  projectActionError?: string | null;
  collapsed?: boolean;
  onToggleCollapse?: (collapsed: boolean) => void;
}

export function ContextRail({
  projects,
  loadingProjects = false,
  selectedConversation,
  focusedProjectId,
  onSelectFocusedProject,
  sources,
  loadingSources,
  sourcesError,
  onRefreshSources,
  knowledge,
  importJob,
  isStreaming,
  onToggleProjectScope,
  scopeActionError,
  onUpdateProject,
  onDeleteProject,
  onRemoveSource,
  selectedSourceId,
  onSelectSource,
  onCreateProject,
  projectActionError,
  collapsed = false,
  onToggleCollapse,
}: ContextRailProps) {
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const safeProjects = Array.isArray(projects) ? projects : [];
  const safeSources = Array.isArray(sources) ? sources : [];
  const activeProjectIds = Array.isArray(selectedConversation?.projectIds) ? selectedConversation.projectIds : [];
  const focusedProject = safeProjects.find((p) => p.id === focusedProjectId) ?? null;

  const handleStartEdit = (project: Project) => {
    setEditingProjectId(project.id);
    setEditName(project.name);
    setEditDesc(project.description || '');
    setEditError(null);
  };

  const handleCancelEdit = () => {
    setEditingProjectId(null);
    setEditName('');
    setEditDesc('');
    setEditError(null);
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProjectId || !onUpdateProject || editPending) return;
    const trimmed = editName.trim();
    if (!trimmed) return;
    setEditPending(true);
    setEditError(null);
    try {
      const res = await onUpdateProject(editingProjectId, trimmed, editDesc.trim());
      if (res !== false) {
        setEditingProjectId(null);
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditPending(false);
    }
  };

  const formatDate = (timestamp?: number) => {
    if (!timestamp) return '未知时间';
    try {
      return new Date(timestamp).toLocaleDateString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
      });
    } catch {
      return '未知时间';
    }
  };

  if (collapsed) {
    return (
      <aside
        className="flex w-12 shrink-0 flex-col items-center border-l border-neutral-200/80 bg-neutral-50/50 py-3 dark:border-neutral-800 dark:bg-neutral-900/50"
        data-testid="context-rail"
        data-collapsed="true"
      >
        <div data-testid="context-rail-collapsed" className="flex flex-col items-center w-full space-y-3">
          {/* Toggle/Expand button */}
          <button
            type="button"
            data-testid="expand-context-rail-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
            title="展开右栏"
            aria-label="展开右栏"
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </button>

          {/* 来源数角标 */}
          <button
            type="button"
            data-testid="rail-collapsed-sources-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="relative flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
            title={`来源列表 (${safeSources.length})`}
            aria-label={`来源列表 (${safeSources.length})`}
          >
            <VideoIcon className="h-4 w-4" />
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-neutral-200 px-1 text-[9px] font-bold text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
              {safeSources.length}
            </span>
          </button>

          {/* 导入任务进行中指示 */}
          {importJob && (importJob.active || importJob.job) && (
            <button
              type="button"
              data-testid="rail-collapsed-import-btn"
              onClick={() => onToggleCollapse?.(false)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
              title={importJob.active ? '导入任务进行中' : '导入任务详情'}
              aria-label={importJob.active ? '导入任务进行中' : '导入任务详情'}
            >
              <RefreshIcon className={`h-4 w-4 ${importJob.active ? 'animate-spin' : ''}`} />
            </button>
          )}

          {/* 项目设置入口 */}
          <button
            type="button"
            data-testid="rail-collapsed-settings-btn"
            onClick={() => onToggleCollapse?.(false)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800"
            title="项目设置"
            aria-label="项目设置"
          >
            <SettingsIcon className="h-4 w-4" />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-neutral-200/80 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/50"
      data-testid="context-rail"
    >
      {/* Rail Header */}
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-4 py-3 dark:border-neutral-800">
        <SectionHeader
          title="知识范围"
          count={selectedConversation ? activeProjectIds.length : safeProjects.length}
          testId="context-rail-header"
        />
        <div className="flex items-center gap-1">
          {onCreateProject && (
            <button
              type="button"
              data-testid="rail-create-project-btn"
              onClick={onCreateProject}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-neutral-600 transition hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-neutral-800"
              title="新建知识库项目"
              aria-label="新建知识库项目"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>新建项目</span>
            </button>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              data-testid="collapse-context-rail-btn"
              onClick={() => onToggleCollapse(true)}
              className="inline-flex items-center justify-center rounded-md p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="折叠右栏"
              aria-label="折叠右栏"
            >
              <ChevronRightIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Scope Action Error */}
      {scopeActionError && (
        <div
          role="alert"
          data-testid="scope-action-error"
          className="mx-3 mt-2 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
          <span>{scopeActionError}</span>
        </div>
      )}

      {/* In-flight Import Job Panel */}
      {importJob && (importJob.active || importJob.job) && (
        <div className="border-b border-neutral-200/60 p-3 dark:border-neutral-800/60">
          <ProjectImportJobPanel
            job={importJob.job}
            busy={importJob.busy}
            actionError={importJob.actionError}
            onCancel={() => void importJob.cancel()}
            onRetry={() => void importJob.retry()}
          />
        </div>
      )}

      {/* Scrollable Project Tree and Sources List */}
      <div className="flex-1 min-h-0 space-y-3 overflow-y-auto p-3">
        {loadingProjects && safeProjects.length === 0 ? (
          <div className="py-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
            正在加载项目…
          </div>
        ) : safeProjects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200/80 p-6 text-center text-xs text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
            <FolderIcon className="mx-auto mb-2 h-7 w-7 text-neutral-300 dark:text-neutral-600" />
            <p className="font-medium text-neutral-600 dark:text-neutral-400">暂无项目知识库</p>
            <p className="mt-1 text-[11px]">创建项目后可在此配置对话知识范围。</p>
          </div>
        ) : (
          <div className="space-y-2" data-testid="context-rail-projects-list">
            {safeProjects.map((project) => {
              const isChecked = activeProjectIds.includes(project.id);
              const isFocused = focusedProjectId === project.id;
              const isUncheckDisabled = isStreaming && isChecked;
              const isCheckboxDisabled = !selectedConversation || isUncheckDisabled;

              const checkboxTitle = isUncheckDisabled
                ? '回答生成中，无法移除知识范围'
                : !selectedConversation
                  ? '请先进入会话以配置知识范围'
                  : isChecked
                    ? `从知识范围移除「${project.name}」`
                    : `加入知识范围「${project.name}」`;

              const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
                // Streaming protection guard: cannot uncheck while streaming
                if (isStreaming && isChecked) {
                  e.preventDefault();
                  return;
                }
                const next = e.target.checked;
                void onToggleProjectScope(project.id, next);
              };

              return (
                <div
                  key={project.id}
                  data-testid={`context-rail-project-item-${project.id}`}
                  className={`rounded-xl border transition-all ${
                    isFocused
                      ? 'border-blue-300/80 bg-white shadow-xs dark:border-blue-900/60 dark:bg-neutral-800/60'
                      : 'border-neutral-200/70 bg-white/60 hover:border-neutral-300 dark:border-neutral-800/80 dark:bg-neutral-850/40 dark:hover:border-neutral-700'
                  }`}
                >
                  {/* Project Header Row */}
                  <div className="flex items-center gap-2.5 p-2.5">
                    {/* Project Checkbox */}
                    <input
                      type="checkbox"
                      id={`context-rail-project-checkbox-${project.id}`}
                      name={`project-scope-${project.id}`}
                      data-testid={`context-rail-project-checkbox-${project.id}`}
                      checked={isChecked}
                      disabled={isCheckboxDisabled}
                      title={checkboxTitle}
                      aria-label={`关联项目：${project.name}`}
                      onChange={handleCheckboxChange}
                      className={`h-4 w-4 rounded border-neutral-300 text-blue-600 focus:ring-blue-500/20 dark:border-neutral-700 dark:bg-neutral-800 ${
                        isUncheckDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      }`}
                    />

                    {/* Project Focus & Expand Click Area */}
                    <button
                      type="button"
                      onClick={() => onSelectFocusedProject(project.id)}
                      className="flex min-w-0 flex-1 items-center justify-between text-left"
                      title={`聚焦项目「${project.name}」`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`truncate text-xs font-semibold ${
                              isFocused
                                ? 'text-blue-900 dark:text-blue-200'
                                : 'text-neutral-800 dark:text-neutral-200'
                            }`}
                          >
                            {project.name}
                          </span>
                        </div>
                        {project.description && (
                          <div className="truncate text-[11px] text-neutral-400 dark:text-neutral-500">
                            {project.description}
                          </div>
                        )}
                      </div>
                      <span className="ml-1 text-[10px] text-neutral-400 dark:text-neutral-500">
                        {isFocused ? '▾' : '▸'}
                      </span>
                    </button>
                  </div>

                  {/* Focused Project: Sources & Project Management */}
                  {isFocused && (
                    <div className="border-t border-neutral-100 bg-neutral-50/40 p-2.5 dark:border-neutral-800/50 dark:bg-neutral-900/40">
                      {/* Project Edit Form */}
                      {editingProjectId === project.id ? (
                        <form
                          data-testid="edit-project-form"
                          className="mb-2 space-y-2 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
                          onSubmit={(e) => void handleSubmitEdit(e)}
                        >
                          <div>
                            <label htmlFor={`edit-project-name-${project.id}`} className="sr-only">
                              项目名称
                            </label>
                            <input
                              type="text"
                              id={`edit-project-name-${project.id}`}
                              name={`edit-project-name-${project.id}`}
                              aria-label="项目名称"
                              data-testid="edit-project-form-name"
                              placeholder="项目名称"
                              value={editName}
                              disabled={editPending}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
                            />
                          </div>
                          <div>
                            <label htmlFor={`edit-project-description-${project.id}`} className="sr-only">
                              项目描述（选填）
                            </label>
                            <input
                              type="text"
                              id={`edit-project-description-${project.id}`}
                              name={`edit-project-description-${project.id}`}
                              aria-label="项目描述（选填）"
                              data-testid="edit-project-form-description"
                              placeholder="项目描述（选填）"
                              value={editDesc}
                              disabled={editPending}
                              onChange={(e) => setEditDesc(e.target.value)}
                              className="w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
                            />
                          </div>
                          {editError && (
                            <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
                              {editError}
                            </p>
                          )}
                          <div className="flex items-center justify-end gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={handleCancelEdit}
                              disabled={editPending}
                              className="rounded px-2 py-0.5 text-xs text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
                            >
                              取消
                            </button>
                            <button
                              type="submit"
                              data-testid="edit-project-form-submit"
                              disabled={editPending || !editName.trim()}
                              className="rounded bg-blue-600 px-2.5 py-0.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
                            >
                              {editPending ? '保存中…' : '保存'}
                            </button>
                          </div>
                        </form>
                      ) : (
                        /* Project Settings Actions Bar */
                        <div className="mb-2 flex items-center justify-between border-b border-neutral-200/60 pb-1.5 text-xs text-neutral-500 dark:border-neutral-800/60 dark:text-neutral-400">
                          <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
                            项目管理
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              data-testid="edit-project-btn"
                              onClick={() => handleStartEdit(project)}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-neutral-200/60 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                              title="编辑项目信息"
                            >
                              <SettingsIcon className="h-3 w-3" />
                              <span>编辑</span>
                            </button>
                            {onDeleteProject && (
                              <ConfirmAction
                                testId="delete-project-btn"
                                label="删除"
                                message={`删除项目「${project.name}」？关联数据将被清除。`}
                                confirmLabel="确认删除"
                                onConfirm={() => onDeleteProject(project.id)}
                                className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-red-50 hover:text-red-600 dark:text-neutral-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                              />
                            )}
                          </div>
                        </div>
                      )}

                      {/* Project Sources Section */}
                      <div className="space-y-2" data-testid="project-sources-section">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <VideoIcon className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
                            <span className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                              关联来源视频
                            </span>
                            <span className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                              {safeSources.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={onRefreshSources}
                            disabled={loadingSources}
                            className="rounded p-1 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                            title="刷新来源列表"
                            aria-label="刷新来源列表"
                          >
                            <RefreshIcon
                              className={`h-3 w-3 ${loadingSources ? 'animate-spin' : ''}`}
                            />
                          </button>
                        </div>

                        {sourcesError && (
                          <div
                            role="alert"
                            className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                          >
                            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                            <span className="break-words">{sourcesError}</span>
                          </div>
                        )}

                        {loadingSources && safeSources.length === 0 ? (
                          <div className="py-4 text-center text-xs text-neutral-400 dark:text-neutral-500">
                            正在读取该项目的知识来源…
                          </div>
                        ) : safeSources.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-neutral-200 p-3 text-center text-[11px] text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
                            暂无关联来源视频
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {safeSources.map((source) => {
                              const isSourceActive = selectedSourceId === source.id;
                              const sourceStatus = knowledge?.state?.byId[source.id];
                              const statusValue = (() => {
                                if (!sourceStatus) return 'unready';
                                switch (sourceStatus.readiness) {
                                  case 'ready':
                                    return 'ready';
                                  case 'indexing':
                                    return 'indexing';
                                  case 'failed':
                                    return 'failed';
                                  case 'pending':
                                    return 'pending';
                                  case 'needs-source-content':
                                    return 'needs-source-content';
                                  default:
                                    return 'unready';
                                }
                              })();

                              return (
                                <div
                                  key={source.id}
                                  data-testid={`source-item-${source.id}`}
                                  onClick={() => onSelectSource?.(source.id)}
                                  className={`group relative flex flex-col gap-1 rounded-lg border p-2 transition cursor-pointer ${
                                    isSourceActive
                                      ? 'border-blue-400 bg-blue-50/50 dark:border-blue-700 dark:bg-blue-950/40'
                                      : 'border-neutral-200/70 bg-white hover:border-neutral-300 dark:border-neutral-800 dark:bg-neutral-850 dark:hover:border-neutral-700'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-1.5">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1">
                                        <StatusDot
                                          status={statusValue}
                                          size="sm"
                                          testId={`source-status-dot-${source.id}`}
                                        />
                                        {source.url ? (
                                          <a
                                            href={source.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            data-testid="source-url-link"
                                            onClick={(e) => e.stopPropagation()}
                                            className="truncate text-xs font-medium text-neutral-800 hover:text-blue-600 dark:text-neutral-200 dark:hover:text-blue-400"
                                            title={source.title || source.url}
                                          >
                                            {source.title || source.url}
                                          </a>
                                        ) : (
                                          <span
                                            className="truncate text-xs font-medium text-neutral-800 dark:text-neutral-200"
                                            title={source.title || '未知来源'}
                                          >
                                            {source.title || '未知来源'}
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    {/* Action Links */}
                                    <div
                                      className="flex shrink-0 items-center gap-1"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {source.url && (
                                        <a
                                          href={source.url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          data-testid={`open-source-${source.id}`}
                                          className="rounded p-1 text-neutral-400 hover:text-blue-600 dark:hover:text-blue-400"
                                          title="打开原视频"
                                          aria-label="打开原视频"
                                        >
                                          <ExternalLinkIcon className="h-3 w-3" />
                                        </a>
                                      )}
                                      {onRemoveSource && (
                                        <ConfirmAction
                                          testId={`remove-source-${source.id}`}
                                          label="移除"
                                          message="仅从当前项目移除；其他项目中的同一来源与知识不受影响。"
                                          confirmLabel="确认移除"
                                          onConfirm={() => onRemoveSource(source.id)}
                                          className="rounded p-1 text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
                                        />
                                      )}
                                    </div>
                                  </div>

                                  {/* Detailed Knowledge Status & Retry */}
                                  <div className="pt-0.5">
                                    <SourceKnowledgeStatusView
                                      sourceId={source.id}
                                      status={knowledge?.state?.byId[source.id]}
                                      retryPending={knowledge?.pendingRetries.has(source.id)}
                                      retryError={knowledge?.retryErrors[source.id]}
                                      onRetry={() => void knowledge?.retry(source.id)}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Rail Footer / Legend */}
      <div className="border-t border-neutral-200/80 p-3 text-[11px] text-neutral-400 dark:border-neutral-800 dark:text-neutral-500">
        <div className="flex items-center justify-between">
          <span>● 已索引 · ◌ 未就绪</span>
          {projectActionError && (
            <span role="alert" className="text-red-500 dark:text-red-400">
              {projectActionError}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
