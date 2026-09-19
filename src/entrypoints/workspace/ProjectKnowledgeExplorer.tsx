import { useState } from 'react';
import type { ProjectKnowledgeItem } from '@/core/messaging';
import {
  formatReferenceRange,
  getReferenceNavigationUrl,
  handleReferenceTimeAction,
} from '@/entrypoints/sidepanel/ReferenceList';
import { SearchIcon, XIcon } from '@/entrypoints/sidepanel/icons';
import { ExternalLinkIcon, RefreshIcon } from './icons';
import type { useProjectKnowledgeExplorer } from './useProjectKnowledgeExplorer';

type Explorer = ReturnType<typeof useProjectKnowledgeExplorer>;

/**
 * One Knowledge chunk with an "open at timestamp" action. Navigation goes
 * through the trusted citation handler used by chat references, so Bilibili
 * parts open at `?p=<part>&t=<seconds>` and invalid identities fail closed.
 */
function KnowledgeItemRow({
  item,
  testIdPrefix,
  showTitle,
}: {
  item: ProjectKnowledgeItem;
  testIdPrefix: string;
  showTitle: boolean;
}) {
  const range = formatReferenceRange(item.reference.fromMs, item.reference.toMs);
  const canOpen = getReferenceNavigationUrl(item.reference) !== null;
  return (
    <li
      data-testid={`${testIdPrefix}-${item.chunkId}`}
      className="space-y-1 rounded-lg border border-neutral-200/70 bg-white px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900/60"
    >
      <div className="flex items-center justify-between gap-2">
        {showTitle ? (
          <span className="truncate text-[11px] font-semibold text-neutral-700 dark:text-neutral-200" title={item.reference.title}>
            {item.reference.title}
          </span>
        ) : (
          <span className="text-[10px] text-neutral-400">片段 {item.chunkIndex + 1}</span>
        )}
        <button
          type="button"
          data-testid={`${testIdPrefix}-open-${item.chunkId}`}
          disabled={!canOpen}
          onClick={() => handleReferenceTimeAction(item.reference)}
          title={canOpen ? `在原视频中打开 ${range ?? ''}` : '无法定位原视频'}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300"
        >
          <ExternalLinkIcon className="h-2.5 w-2.5" />
          <span>{range ?? '打开'}</span>
        </button>
      </div>
      <p className="line-clamp-4 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-neutral-600 dark:text-neutral-300">
        {item.content}
      </p>
    </li>
  );
}

function StatusMessage({ testId, tone, children }: { testId: string; tone: 'muted' | 'error'; children: string }) {
  return (
    <p
      data-testid={testId}
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-lg px-3 py-2 text-[11px] ${
        tone === 'error'
          ? 'border border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300'
          : 'text-neutral-500 dark:text-neutral-400'
      }`}
    >
      {children}
    </p>
  );
}

export function ProjectKnowledgeExplorer({
  explorer,
  embedded = false,
}: {
  explorer: Explorer;
  embedded?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const { search, browse } = explorer;

  return (
    <div
      data-testid="project-knowledge-explorer"
      className={`space-y-3 ${embedded ? '' : 'rounded-xl border border-neutral-200/80 p-4 dark:border-neutral-800'}`}
    >
      <form
        data-testid="knowledge-search-form"
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void explorer.runSearch(draft);
        }}
      >
        <div className="relative flex min-w-0 flex-1 items-center">
          <label htmlFor="knowledge-search-input" className="sr-only">
            在此项目的知识中搜索
          </label>
          <SearchIcon className="absolute left-2.5 h-3.5 w-3.5 text-neutral-400" />
          <input
            type="search"
            id="knowledge-search-input"
            name="knowledge-search-input"
            aria-label="在此项目的知识中搜索"
            data-testid="knowledge-search-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="在此项目的知识中搜索…"
            className="w-full rounded-lg border border-neutral-300 bg-white py-1.5 pl-8 pr-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          />
        </div>
        <button
          type="submit"
          data-testid="knowledge-search-submit"
          disabled={!draft.trim()}
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
        >
          搜索
        </button>
        {search.status !== 'idle' && (
          <button
            type="button"
            data-testid="knowledge-search-clear"
            onClick={() => {
              setDraft('');
              explorer.clearSearch();
            }}
            className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
            title="清除搜索"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </form>

      {search.status === 'loading' && (
        <p data-testid="knowledge-search-loading" className="flex items-center gap-1.5 text-[11px] text-neutral-500">
          <RefreshIcon className="h-3 w-3 animate-spin" />
          <span>正在搜索「{search.query}」…</span>
        </p>
      )}
      {search.status === 'empty' && (
        <StatusMessage testId="knowledge-search-empty" tone="muted">
          {`没有找到与「${search.query}」相关的知识。只有「可检索」的来源会参与搜索。`}
        </StatusMessage>
      )}
      {search.status === 'error' && (
        <StatusMessage testId="knowledge-search-error" tone="error">
          {`搜索失败：${search.error ?? '未知错误'}`}
        </StatusMessage>
      )}
      {search.status === 'results' && (
        <div className="space-y-1.5">
          <p data-testid="knowledge-search-count" className="text-[11px] text-neutral-500">
            {`「${search.query}」共 ${search.hits.length} 条结果`}
          </p>
          <ul
            data-testid="knowledge-search-results"
            className={`space-y-1.5 ${embedded ? '' : 'max-h-96 overflow-y-auto'}`}
          >
            {search.hits.map((hit) => (
              <KnowledgeItemRow key={hit.chunkId} item={hit} testIdPrefix="knowledge-hit" showTitle />
            ))}
          </ul>
        </div>
      )}

      {browse.status !== 'idle' && (
        <div data-testid="source-knowledge-panel" className="space-y-1.5 border-t border-neutral-200/70 pt-3 dark:border-neutral-800">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              {`「${browse.sourceTitle}」的知识片段`}
            </span>
            <button
              type="button"
              data-testid="source-knowledge-close"
              onClick={explorer.closeSource}
              className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
              title="关闭"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          {browse.status === 'loading' && (
            <p data-testid="source-knowledge-loading" className="flex items-center gap-1.5 text-[11px] text-neutral-500">
              <RefreshIcon className="h-3 w-3 animate-spin" />
              <span>正在读取…</span>
            </p>
          )}
          {browse.status === 'empty' && (
            <StatusMessage testId="source-knowledge-empty" tone="muted">
              该来源还没有可检索的知识片段。
            </StatusMessage>
          )}
          {browse.status === 'error' && (
            <StatusMessage testId="source-knowledge-error" tone="error">
              {`读取失败：${browse.error ?? '未知错误'}`}
            </StatusMessage>
          )}
          {browse.status === 'results' && (
            <ul
              data-testid="source-knowledge-chunks"
              className={`space-y-1.5 ${embedded ? '' : 'max-h-96 overflow-y-auto'}`}
            >
              {browse.chunks.map((chunk) => (
                <KnowledgeItemRow key={chunk.chunkId} item={chunk} testIdPrefix="source-chunk" showTitle={false} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
