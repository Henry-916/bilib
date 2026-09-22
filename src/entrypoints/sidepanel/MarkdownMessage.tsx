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
  skin?: 'default' | 'exlibris';
}

export function MarkdownMessage({
  content,
  pending = false,
  onSeek,
  references,
  onReferenceClick,
  skin = 'default',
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
                skin={skin}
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
            className="mx-0.5 inline-flex items-center font-mono text-meta text-fg-muted"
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
          className="text-accent-text underline decoration-accent-soft underline-offset-2 transition-colors hover:text-accent"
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

      return <CodeCard language={language} rawCode={rawCode} skin={skin} />;
    },

    // Standalone inline code: rendered as a subtle pill badge
    code: ({ children, className }) => {
      return (
        <code
          className={
            skin === 'exlibris'
              ? `rounded-[4px] bg-surface px-1 py-0.5 font-mono text-[12px] text-accent-text ${className ?? ''}`
              : `rounded-md bg-accent-soft px-1 py-0.5 font-mono text-[12px] text-accent-text ${className ?? ''}`
          }
        >
          {children}
        </code>
      );
    },

    p: ({ children }) => (
      <p
        className={
          skin === 'exlibris'
            ? 'my-3 first:mt-0 last:mb-0 font-serif text-read text-fg'
            : 'my-2 first:mt-0 last:mb-0 text-body text-fg'
        }
      >
        {children}
      </p>
    ),

    h1: ({ children }) => (
      <h1
        className={
          skin === 'exlibris'
            ? 'mt-3.5 mb-1.5 pb-1 font-serif text-[15px] font-semibold leading-snug text-fg'
            : 'mt-3.5 mb-1.5 border-b border-subtle pb-1 text-[15px] font-semibold leading-snug text-fg'
        }
      >
        {children}
      </h1>
    ),

    h2: ({ children }) => (
      <h2
        className={
          skin === 'exlibris'
            ? 'mt-3 mb-1 font-serif text-title font-semibold text-fg'
            : 'mt-3 mb-1 text-title font-semibold text-fg'
        }
      >
        {children}
      </h2>
    ),

    h3: ({ children }) => (
      <h3
        className={
          skin === 'exlibris'
            ? 'mt-2.5 mb-0.5 font-serif text-body font-semibold text-fg'
            : 'mt-2.5 mb-0.5 text-body font-semibold text-fg'
        }
      >
        {children}
      </h3>
    ),

    ul: ({ children }) => (
      <ul
        className={
          skin === 'exlibris'
            ? 'my-2 list-disc space-y-1.5 pl-[18px] font-serif text-read text-fg-body marker:text-accent'
            : 'my-2 list-disc space-y-1.5 pl-[18px] text-body text-fg-body marker:text-accent'
        }
      >
        {children}
      </ul>
    ),

    ol: ({ children }) => (
      <ol
        className={
          skin === 'exlibris'
            ? 'my-2 list-decimal space-y-1.5 pl-[18px] font-serif text-read text-fg-body marker:text-accent'
            : 'my-2 list-decimal space-y-1.5 pl-[18px] text-body text-fg-body marker:text-accent'
        }
      >
        {children}
      </ol>
    ),

    li: ({ children }) => <li className="pl-0.5 leading-[1.65]">{children}</li>,

    blockquote: ({ children }) => (
      <blockquote
        className={
          skin === 'exlibris'
            ? 'my-2 border-l-2 border-accent-soft pl-3 font-serif text-read italic text-fg-muted'
            : 'my-2 border-l-2 border-accent-soft pl-3 text-body italic text-fg-muted'
        }
      >
        {children}
      </blockquote>
    ),

    table: ({ children }) => (
      <div
        className={
          skin === 'exlibris'
            ? 'my-2.5 max-w-full overflow-x-auto rounded-[4px] bg-surface p-1'
            : 'my-2.5 max-w-full overflow-x-auto rounded-lg border border-subtle'
        }
      >
        <table className="w-full border-collapse text-left text-meta">{children}</table>
      </div>
    ),

    thead: ({ children }) => (
      <thead className="bg-surface text-fg-body">
        {children}
      </thead>
    ),

    th: ({ children }) => (
      <th
        className={
          skin === 'exlibris'
            ? 'px-2.5 py-1.5 font-semibold'
            : 'border-b border-subtle px-2.5 py-1.5 font-semibold'
        }
      >
        {children}
      </th>
    ),

    td: ({ children }) => (
      <td
        className={
          skin === 'exlibris'
            ? 'px-2.5 py-1.5'
            : 'border-b border-subtle px-2.5 py-1.5 last:border-b-0'
        }
      >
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

    hr: () => <hr className="my-3 border-subtle" />,
  };

  return (
    <div className="group/markdown relative text-body">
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
        <div className="mt-1.5 flex items-center gap-3 text-meta text-fg-subtle">
          <button
            type="button"
            className="inline-flex items-center gap-1 transition-colors hover:text-fg-muted hover:underline"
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

function CodeCard({
  language,
  rawCode,
  skin = 'default',
}: {
  language: string;
  rawCode: string;
  skin?: 'default' | 'exlibris';
}) {
  const { status, copy } = useCopyTimeout();

  return (
    <div
      className={
        skin === 'exlibris'
          ? 'my-2.5 overflow-hidden rounded-[4px] bg-surface'
          : 'my-2.5 overflow-hidden rounded-xl border border-subtle bg-accent-soft'
      }
    >
      <div
        className={
          skin === 'exlibris'
            ? 'flex items-center justify-between px-3 py-1 font-mono text-meta text-fg-muted'
            : 'flex items-center justify-between border-b border-subtle px-3 py-1 font-mono text-meta text-fg-muted'
        }
      >
        <span className="lowercase">{language}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-accent-soft-hover hover:text-fg"
          onClick={() => void copy(rawCode)}
          title="复制代码"
          aria-label="复制代码"
        >
          {status === 'copied' ? (
            <>
              <CheckIcon className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
            </>
          ) : status === 'error' ? (
            <span className="text-red-500">复制失败</span>
          ) : (
            <>
              <CopyIcon className="w-3 h-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-[1.6] text-fg">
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
