import React, { useCallback, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { MessageReference } from '@/core/references';
import { CitationPill, shortSourceLabel } from '@/ui/components/CitationPill';
import { remarkCitation } from './remarkCitation';
import { remarkTimestamp } from './remarkTimestamp';
import { TimestampButton } from './TimestampButton';
import { Caret } from './Caret';
import { CheckIcon, CopyIcon } from './icons';

export interface MarkdownMessageProps {
  content: string;
  pending?: boolean;
  onSeek?: (ms: number) => void;
  references?: MessageReference[];
  onReferenceClick?: (reference: MessageReference) => void;
}

export function MarkdownMessage({
  content,
  pending = false,
  onSeek,
  references,
  onReferenceClick,
}: MarkdownMessageProps) {
  const { status: copyStatus, copy: copyMessage } = useCopyTimeout();

  const shortLabels = useMemo(
    () => (references && references.length > 0 ? shortSourceLabel(references) : new Map<string, string>()),
    [references],
  );

  const components: Components = {
    // Disable remote image rendering for security and layout preservation
    img: () => null,

    // Safe link rendering: differentiate verified citations, verified internal timestamps, and external links
    a: ({ href, children, ...props }) => {
      // Citation link branch
      const citeAttr = (props as Record<string, unknown>)['data-vsub-citation'];
      const citeMatch = /^#cite:(.+)$/.exec(href ?? '');
      if (citeMatch) {
        if (typeof citeAttr === 'string' && citeAttr === citeMatch[1]) {
          const id = citeMatch[1];
          const ref = references?.find(
            (r) => r.chunkId === id || r.id === `knowledge:${id}` || r.id === id,
          );
          if (ref) {
            const shortLabel = shortLabels.get(ref.id) ?? shortLabels.get(id);
            return (
              <CitationPill
                reference={ref}
                shortLabel={shortLabel}
                onClick={onReferenceClick ? () => onReferenceClick(ref) : undefined}
              />
            );
          }
        }
        // Unmatched/forged citation or invalid cite link -> silently drop
        return null;
      }

      // Verified internal timestamp branch
      const tsAttr = (props as Record<string, unknown>)['data-vsub-timestamp'];
      const match = /^#ts:(\d+)$/.exec(href ?? '');
      const ms = Number(tsAttr);

      if (
        match &&
        typeof tsAttr === 'string' &&
        tsAttr === match[1] &&
        Number.isSafeInteger(ms) &&
        ms >= 0
      ) {
        if (onSeek) {
          return <TimestampButton ms={ms} stamp={String(children)} onSeek={onSeek} />;
        }
        return (
          <span
            className="mx-0.5 inline-flex items-center font-mono text-[11px] text-neutral-500 dark:text-neutral-400"
            data-testid="non-interactive-timestamp"
          >
            {children}
          </span>
        );
      }

      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline underline-offset-2 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
        >
          {children}
        </a>
      );
    },

    // Fenced code blocks: managed completely by pre (handles language tag, scroll, copy button)
    pre: ({ children }) => {
      let language = 'code';
      let rawCode = '';

      if (React.isValidElement(children)) {
        const codeProps = children.props as { className?: string; children?: React.ReactNode };
        language = getCodeLanguage(codeProps.className);
        rawCode = extractText(codeProps.children).replace(/\n$/, '');
      } else {
        rawCode = extractText(children).replace(/\n$/, '');
      }

      return <CodeCard language={language} rawCode={rawCode} />;
    },

    // Standalone inline code: rendered as a subtle pill badge
    code: ({ children, className }) => {
      return (
        <code
          className={`rounded bg-neutral-200/80 px-1 py-0.5 font-mono text-[11px] text-pink-600 dark:bg-neutral-700/80 dark:text-pink-400 ${className ?? ''}`}
        >
          {children}
        </code>
      );
    },

    p: ({ children }) => (
      <p className="my-1.5 first:mt-0 last:mb-0 leading-relaxed text-neutral-800 dark:text-neutral-200">
        {children}
      </p>
    ),

    h1: ({ children }) => (
      <h1 className="mt-2.5 mb-1 text-sm font-semibold text-neutral-900 dark:text-neutral-100 border-b border-neutral-200/60 pb-0.5 dark:border-neutral-800">
        {children}
      </h1>
    ),

    h2: ({ children }) => (
      <h2 className="mt-2 mb-1 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
        {children}
      </h2>
    ),

    h3: ({ children }) => (
      <h3 className="mt-1.5 mb-0.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
        {children}
      </h3>
    ),

    ul: ({ children }) => (
      <ul className="my-1.5 list-disc pl-4 space-y-0.5 text-neutral-800 dark:text-neutral-200">
        {children}
      </ul>
    ),

    ol: ({ children }) => (
      <ol className="my-1.5 list-decimal pl-4 space-y-0.5 text-neutral-800 dark:text-neutral-200">
        {children}
      </ol>
    ),

    li: ({ children }) => <li className="leading-relaxed">{children}</li>,

    blockquote: ({ children }) => (
      <blockquote className="my-1.5 border-l-2 border-neutral-300 pl-2.5 italic text-neutral-600 dark:border-neutral-700 dark:text-neutral-400">
        {children}
      </blockquote>
    ),

    table: ({ children }) => (
      <div className="my-2 max-w-full overflow-x-auto rounded border border-neutral-200 dark:border-neutral-700/80">
        <table className="w-full border-collapse text-left text-xs">{children}</table>
      </div>
    ),

    thead: ({ children }) => (
      <thead className="bg-neutral-100 dark:bg-neutral-800/80 text-neutral-700 dark:text-neutral-300">
        {children}
      </thead>
    ),

    th: ({ children }) => (
      <th className="border-b border-neutral-200 px-2 py-1 font-semibold dark:border-neutral-700">
        {children}
      </th>
    ),

    td: ({ children }) => (
      <td className="border-b border-neutral-100 px-2 py-1 last:border-b-0 dark:border-neutral-800">
        {children}
      </td>
    ),

    input: (props) => {
      if (props.type === 'checkbox') {
        return (
          <input
            type="checkbox"
            checked={props.checked}
            disabled
            readOnly
            className="mr-1.5 rounded align-middle"
          />
        );
      }
      return null;
    },

    hr: () => <hr className="my-2 border-neutral-200 dark:border-neutral-800" />,
  };

  return (
    <div className="group/markdown relative text-xs">
      <div className="break-words">
        <ReactMarkdown
          skipHtml
          remarkPlugins={[remarkGfm, remarkTimestamp, remarkCitation]}
          components={components}
        >
          {content}
        </ReactMarkdown>
        {pending && <Caret />}
      </div>

      {content.trim().length > 0 && (
        <div className="mt-1.5 flex items-center justify-end border-t border-neutral-200/50 pt-1 text-[11px] text-neutral-400 dark:border-neutral-700/40">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-neutral-500 transition-colors hover:bg-neutral-200/70 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-700/70 dark:hover:text-neutral-200"
            onClick={() => void copyMessage(content)}
            title="复制 Markdown 原文"
            aria-label="复制 Markdown 原文"
          >
            {copyStatus === 'copied' ? (
              <>
                <CheckIcon className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
              </>
            ) : copyStatus === 'error' ? (
              <span className="text-red-500">复制失败</span>
            ) : (
              <>
                <CopyIcon className="w-3 h-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

function CodeCard({ language, rawCode }: { language: string; rawCode: string }) {
  const { status, copy } = useCopyTimeout();

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-neutral-200/80 bg-neutral-900 text-neutral-100 shadow-sm dark:border-neutral-800 dark:bg-neutral-950">
      <div className="flex items-center justify-between border-b border-neutral-800 bg-neutral-800/80 px-2.5 py-1 text-[11px] font-mono text-neutral-400">
        <span className="lowercase">{language}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-neutral-700/70 hover:text-neutral-200"
          onClick={() => void copy(rawCode)}
          title="复制代码"
          aria-label="复制代码"
        >
          {status === 'copied' ? (
            <>
              <CheckIcon className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-400">已复制</span>
            </>
          ) : status === 'error' ? (
            <span className="text-red-400">复制失败</span>
          ) : (
            <>
              <CopyIcon className="w-3 h-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed">
        <pre className="!m-0 !bg-transparent !p-0">
          <code>{rawCode}</code>
        </pre>
      </div>
    </div>
  );
}

function extractText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractText(props?.children);
  }
  return '';
}

export function getCodeLanguage(className?: string): string {
  const match = /(?:^|\s)language-([a-zA-Z0-9_-]+)(?:\s|$)/.exec(className ?? '');
  return match?.[1] ?? 'code';
}

function useCopyTimeout() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copy = useCallback(async (text: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('error');
    }
    timerRef.current = setTimeout(() => {
      setStatus('idle');
    }, 1500);
  }, []);

  return { status, copy };
}
