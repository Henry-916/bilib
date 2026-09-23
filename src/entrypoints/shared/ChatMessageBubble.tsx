import React, { useEffect, useId, useRef, useState } from 'react';
import type { ChatAttachment } from '@/core/messaging';
import { send } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import {
  computeTranscriptFingerprint,
  formatTimestamp,
  type Cue,
  type VideoInfo,
} from '@/core/transcript';
import { MarkdownMessage } from '@/entrypoints/sidepanel/MarkdownMessage';
import {
  ReferenceList,
  formatReferenceRange,
  handleReferenceTimeAction,
  isCurrentVideoReference,
  openExternalUrl,
  type MessageReferenceWithVideo,
} from '@/entrypoints/sidepanel/ReferenceList';
import { PlateCard } from '@/ui/components/PlateCard';
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronRightIcon,
  XIcon,
} from '@/entrypoints/sidepanel/icons';

export interface ToolRunDisplay {
  id: string;
  name: string;
  args: string;
  status: 'running' | 'confirm' | 'ok' | 'error';
  preview?: string;
  display?: string;
  write?: boolean;
}

export interface ChatEntryDisplay {
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachment[];
  reasoning?: string;
  tools?: ToolRunDisplay[];
  progress?: { done: number; total: number } | null;
  pending?: boolean;
  references?: MessageReferenceWithVideo[];
}

export interface ChatMessageBubbleProps {
  entry: ChatEntryDisplay;
  onSeek?: (ms: number) => void;
  onConfirm?: (id: string, ok: boolean) => void;
  onReferenceTime?: (reference: MessageReferenceWithVideo) => void;
  currentVideo?: VideoInfo | null;
  skin?: 'default' | 'exlibris';
  currentCues?: Cue[];
  sourceLang?: string;
  targetLang?: string;
}

/**
 * Derives source passage text by slicing loaded current video cues overlapping [fromMs, toMs].
 * Strict provenance: ref.video != null && ref.video.tid === currentVideo.tid && ref.video.vid === currentVideo.vid
 * Returns null if ref does not match current video identity, cues are empty, or no cues overlap.
 */
function getSourceQuote(
  ref: MessageReferenceWithVideo,
  currentVideo: VideoInfo | null | undefined,
  currentCues: Cue[] | undefined,
): string | null {
  if (!currentVideo || !currentCues || currentCues.length === 0) return null;
  if (
    !ref.video ||
    ref.video.tid !== currentVideo.tid ||
    ref.video.vid !== currentVideo.vid
  ) {
    return null;
  }
  if (typeof ref.fromMs !== 'number' || typeof ref.toMs !== 'number') return null;

  const overlapping = currentCues.filter(
    (cue) => cue.fromMs < ref.toMs && cue.toMs > ref.fromMs,
  );
  if (overlapping.length === 0) return null;

  const content = overlapping.map((c) => c.content.trim()).filter(Boolean).join(' ');
  return content || null;
}

/**
 * Counts total distinct cues from current video covered by the message's trusted references.
 * Strict provenance: ref.video != null && ref.video.tid === currentVideo.tid && ref.video.vid === currentVideo.vid
 * Returns null if no genuine count can be determined (cross-video, no cues, or no overlap).
 */
function getCoveredCueCount(
  references: MessageReferenceWithVideo[],
  currentVideo: VideoInfo | null | undefined,
  currentCues: Cue[] | undefined,
): number | null {
  if (!currentVideo || !currentCues || currentCues.length === 0) return null;

  const matchedIndices = new Set<number>();
  for (const ref of references) {
    if (
      !ref.video ||
      ref.video.tid !== currentVideo.tid ||
      ref.video.vid !== currentVideo.vid
    ) {
      continue;
    }
    if (typeof ref.fromMs !== 'number' || typeof ref.toMs !== 'number') continue;

    for (const cue of currentCues) {
      if (cue.fromMs < ref.toMs && cue.toMs > ref.fromMs) {
        matchedIndices.add(cue.idx);
      }
    }
  }

  return matchedIndices.size > 0 ? matchedIndices.size : null;
}

export function ChatMessageBubble({
  entry,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
  skin = 'default',
  currentCues = [],
  sourceLang,
  targetLang = 'zh-CN',
}: ChatMessageBubbleProps) {
  const effectiveOnReferenceTime =
    onReferenceTime ??
    ((ref: MessageReferenceWithVideo) => {
      handleReferenceTimeAction(ref, { currentVideo, onSeek });
    });

  if (entry.role === 'user') {
    return (
      <div className="flex justify-end text-right" data-testid="user-message-bubble">
        <div
          className={
            skin === 'exlibris'
              ? 'inline-block max-w-[85%] break-words rounded-[4px] border border-subtle bg-surface-hover px-3.5 py-2.5 text-left font-serif text-read text-fg'
              : 'inline-block max-w-[85%] break-words rounded-2xl rounded-tr-sm bg-accent px-3.5 py-2.5 text-left text-body text-accent-fg shadow-pill'
          }
        >
          {entry.attachments && entry.attachments.length > 0 ? (
            <>
              {entry.attachments.map((attachment, index) => (
                <img
                  key={index}
                  src={attachment.dataUrl}
                  alt="截图"
                  className="mb-1.5 max-h-32 rounded-lg border border-white/20 object-cover"
                />
              ))}
              {entry.text}
            </>
          ) : (
            entry.text
          )}
        </div>
      </div>
    );
  }

  const tools = entry.tools ?? [];
  const hasTools = tools.length > 0;
  const references = entry.references ?? [];
  const hasReferences = references.length > 0;
  const hasCitationMarkers = /\[\[cite:[^\]]+\]\]/.test(entry.text || '');
  // Fix 8: In Ex Libris skin, render trusted reference section independently of raw cite markers
  const shouldShowLegacyReferenceList =
    hasReferences && (skin === 'exlibris' || !hasCitationMarkers);
  const idle =
    Boolean(entry.pending) &&
    !entry.text &&
    !entry.reasoning &&
    !hasTools &&
    !hasReferences;

  // Genuine cues read annotation count
  const annotationCueCount =
    skin === 'exlibris' && hasReferences
      ? getCoveredCueCount(references, currentVideo, currentCues)
      : null;

  return (
    <div className="space-y-2.5" data-testid="assistant-message-bubble">
      {annotationCueCount !== null ? (
        <div
          data-testid="assistant-annotation-count"
          className="font-serif text-[10px] uppercase tracking-[0.2em] text-accent-label"
        >
          ANNOTATION · {annotationCueCount} CUES READ
        </div>
      ) : null}

      {entry.reasoning ? (
        <Reasoning text={entry.reasoning} answering={Boolean(entry.text)} skin={skin} />
      ) : null}

      {hasTools
        ? tools.map((tool) => (
            <ToolStep key={tool.id} tool={tool} onConfirm={onConfirm} skin={skin} />
          ))
        : null}

      {entry.progress && entry.pending ? <Progress {...entry.progress} /> : null}
      {idle ? <Waiting /> : null}

      {entry.text || hasReferences ? (
        <div
          className={
            skin === 'exlibris'
              ? 'max-w-full break-words text-left font-serif text-read text-fg-body'
              : 'max-w-full break-words text-left text-body text-fg-body'
          }
          data-testid="assistant-message-body"
        >
          {entry.text ? (
            <MarkdownMessage
              content={entry.text}
              pending={entry.pending}
              onSeek={onSeek}
              references={references}
              onReferenceClick={effectiveOnReferenceTime}
              skin={skin}
            />
          ) : null}

          {shouldShowLegacyReferenceList ? (
            skin === 'exlibris' ? (
              <ExLibrisReferenceSection
                references={references}
                currentVideo={currentVideo}
                currentCues={currentCues}
                sourceLang={sourceLang}
                targetLang={targetLang}
                onReferenceTime={effectiveOnReferenceTime}
              />
            ) : (
              <ReferenceList
                references={references}
                onReferenceTime={effectiveOnReferenceTime}
                currentVideo={currentVideo}
              />
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Ex Libris two-level citation rendering hierarchy per §3.3:
 * Level 1: PlateCard for the first reference IF AND ONLY IF references[0] is strictly locally quotable.
 * Level 2: Footnote time pills for all other references ("Also ✦1:19:04...").
 * Fallback: If references[0] is not locally quotable, render zero PlateCards and ALL refs as clickable pills.
 */
function ExLibrisReferenceSection({
  references,
  currentVideo,
  currentCues,
  sourceLang,
  targetLang,
  onReferenceTime,
}: {
  references: MessageReferenceWithVideo[];
  currentVideo?: VideoInfo | null;
  currentCues?: Cue[];
  sourceLang?: string;
  targetLang: string;
  onReferenceTime: (reference: MessageReferenceWithVideo) => void;
}) {
  const [translatedData, setTranslatedData] = useState<{
    key: string;
    cues: Cue[];
  } | null>(null);

  const tid = currentVideo?.tid ?? '';
  const vid = currentVideo?.vid ?? '';
  const fp = currentCues && currentCues.length > 0
    ? computeTranscriptFingerprint(currentCues, sourceLang ?? '')
    : '';
  const liveLookupKey = `${tid}:${vid}:${fp}:${targetLang}`;

  // Stored translation lookup with immediate clearing and key association (Fix 2 & Fix 3)
  useEffect(() => {
    // Immediately clear translatedCues before async query resolution
    setTranslatedData(null);

    if (!currentVideo || !currentCues || currentCues.length === 0 || !tid || !vid) {
      return;
    }

    let active = true;
    const requestKey = `${tid}:${vid}:${fp}:${targetLang}`;

    void send({
      type: 'GET_TRANSLATION',
      videoRef: { tid: currentVideo.tid, vid: currentVideo.vid },
      targetLang,
      originalFingerprint: fp,
    }).then((stored) => {
      if (!active) return;
      if (stored && stored.cues && stored.cues.length > 0) {
        setTranslatedData({ key: requestKey, cues: stored.cues });
      } else {
        setTranslatedData(null);
      }
    }).catch(() => {
      if (active) setTranslatedData(null);
    });

    return () => {
      active = false;
    };
  }, [tid, vid, fp, targetLang]);

  const translatedCues = translatedData && translatedData.key === liveLookupKey
    ? translatedData.cues
    : null;

  // Fix 4: Only references[0] may become PlateCard if it is strictly locally quotable
  const firstRef = references[0];
  const firstRefEn = firstRef ? getSourceQuote(firstRef, currentVideo, currentCues) : null;
  const isFirstQuotable = Boolean(firstRefEn);

  const plateRef = isFirstQuotable ? firstRef! : null;
  const plateQuote = isFirstQuotable && plateRef
    ? {
        en: firstRefEn!,
        zh: translatedCues ? getSourceQuote(plateRef, currentVideo, translatedCues) : null,
      }
    : null;

  // Footnote references: all remaining references (or all references if first is not quotable)
  const footnoteRefs: Array<{
    ref: MessageReferenceWithVideo;
    sourceQuote?: { en: string; zh: string | null };
  }> = [];

  references.forEach((ref, index) => {
    if (index === 0 && isFirstQuotable) return; // Served by PlateCard
    const en = getSourceQuote(ref, currentVideo, currentCues);
    const zh = en && translatedCues ? getSourceQuote(ref, currentVideo, translatedCues) : null;
    footnoteRefs.push({
      ref,
      sourceQuote: en ? { en, zh } : undefined,
    });
  });

  const getFooterTimeLabel = (ref: MessageReferenceWithVideo) => {
    const timeRange = formatReferenceRange(ref.fromMs, ref.toMs);
    return timeRange ? `✦ ${timeRange} — 跳到这里` : '✦ 跳到这里';
  };

  return (
    <div className="mt-3.5 space-y-3" data-testid="reference-section">
      {plateRef && plateQuote ? (
        <div data-testid="reference-item">
          <PlateCard
            label="Cited Passage"
            testId="plate-card"
            footer={
              <span data-testid="plate-jump-button">
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onReferenceTime(plateRef);
                  }}
                  className="inline-flex cursor-pointer items-center justify-center border-0 bg-transparent p-0 font-mono text-[9.5px] tracking-[0.1em] text-accent-text transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  title={getFooterTimeLabel(plateRef)}
                  aria-label={getFooterTimeLabel(plateRef)}
                  data-testid="reference-time-chip"
                >
                  {getFooterTimeLabel(plateRef)}
                </button>
              </span>
            }
          >
            <blockquote
              lang="en"
              className="my-3 text-center font-serif text-[15px] italic leading-[1.6] text-fg"
            >
              “{plateQuote.en}”
            </blockquote>
            {plateQuote.zh ? (
              <p className="my-2 text-center font-serif text-[12.5px] leading-[1.65] text-fg-muted">
                {plateQuote.zh}
              </p>
            ) : null}
            {/* Real visible semantic source identity title/link per Fix 6 */}
            <div className="mt-2 text-center font-mono text-[10px] text-fg-subtle">
              {plateRef.url ? (
                <a
                  href={plateRef.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    e.preventDefault();
                    openExternalUrl(plateRef.url!);
                  }}
                  className="hover:text-accent-text hover:underline"
                  data-testid="reference-title-link"
                  title={plateRef.title || plateRef.url}
                  aria-label={plateRef.title || plateRef.url}
                >
                  {plateRef.title || plateRef.url}
                </a>
              ) : (
                <span
                  data-testid="reference-title-text"
                  title={plateRef.title}
                >
                  {plateRef.title || '未知来源'}
                </span>
              )}
            </div>
          </PlateCard>
        </div>
      ) : null}

      {footnoteRefs.length > 0 ? (
        <div className="relative flex flex-wrap items-center gap-1.5" data-testid="footnote-cites-row">
          <span className="font-serif text-[11px] uppercase tracking-[0.14em] text-fg-subtle">
            Also
          </span>
          {footnoteRefs.map(({ ref, sourceQuote }, index) => (
            <FootnotePill
              key={ref.id}
              index={index}
              reference={ref}
              sourceQuote={sourceQuote}
              onReferenceTime={onReferenceTime}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FootnotePill({
  reference,
  index,
  sourceQuote,
  onReferenceTime,
}: {
  reference: MessageReferenceWithVideo;
  index: number;
  sourceQuote?: { en: string; zh: string | null };
  onReferenceTime: (reference: MessageReferenceWithVideo) => void;
}) {
  const [showTip, setShowTip] = useState(false);
  const reactId = useId();
  const timeRange = formatReferenceRange(reference.fromMs, reference.toMs) || (
    typeof reference.fromMs === 'number' && reference.fromMs >= 0
      ? formatTimestamp(reference.fromMs)
      : ''
  );
  const stampLabel = timeRange ? `✦ ${timeRange}` : '✦ 来源';
  const hasTip = Boolean(sourceQuote?.en);
  const sanitizedRefId = (reference.id || String(index)).replace(/[^a-zA-Z0-9_-]/g, '_');
  const sanitizedReactId = reactId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const tipId = `cite-tip-${sanitizedReactId}-${sanitizedRefId}`;

  return (
    <div
      className="relative inline-flex items-center gap-1"
      data-testid="reference-item"
      onMouseEnter={() => hasTip && setShowTip(true)}
      onMouseLeave={() => setShowTip(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onReferenceTime(reference);
        }}
        onFocus={() => hasTip && setShowTip(true)}
        onBlur={() => setShowTip(false)}
        title={reference.title || stampLabel}
        aria-label={reference.title || stampLabel}
        aria-describedby={showTip && hasTip ? tipId : undefined}
        data-testid="reference-time-chip"
        className="inline-flex h-[22px] cursor-pointer items-center rounded-[3px] border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-accent-soft px-2 font-mono text-[10.5px] font-medium leading-none text-accent-text transition-colors hover:bg-accent-soft-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        {stampLabel}
      </button>

      {/* Real visible semantic source title or link (understated, faithful to layout) */}
      {reference.url ? (
        <a
          href={reference.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            openExternalUrl(reference.url!);
          }}
          className="max-w-[120px] truncate font-mono text-[10px] text-fg-subtle hover:text-accent-text hover:underline"
          data-testid="reference-title-link"
          title={reference.title || reference.url}
          aria-label={reference.title || reference.url}
        >
          {reference.title || reference.url}
        </a>
      ) : (
        <span
          className="max-w-[120px] truncate font-mono text-[10px] text-fg-subtle"
          data-testid="reference-title-text"
          title={reference.title}
        >
          {reference.title || '未知来源'}
        </span>
      )}

      {showTip && sourceQuote ? (
        <div
          id={tipId}
          role="tooltip"
          data-testid="cite-hover-card"
          className="tip-in pointer-events-none absolute bottom-full left-0 z-50 mb-[9px] min-w-[200px] max-w-[280px] rounded-[6px] border border-[rgb(var(--vsub-accent-rgb)/0.22)] bg-popover p-[11px_13px] shadow-pop backdrop-blur-[14px]"
        >
          <div className="font-mono text-[9.5px] tracking-[0.1em] text-accent-text">
            {timeRange}
          </div>
          <div lang="en" className="mt-1.5 font-serif text-[13.5px] italic leading-[1.6] text-fg-strong">
            “{sourceQuote.en}”
          </div>
          {sourceQuote.zh ? (
            <div className="mt-1 font-serif text-[12.5px] leading-[1.65] text-fg-muted">
              {sourceQuote.zh}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface ChatMessageListProps {
  entries: ChatEntryDisplay[];
  onSeek?: (ms: number) => void;
  onConfirm?: (id: string, ok: boolean) => void;
  onReferenceTime?: (reference: MessageReferenceWithVideo) => void;
  currentVideo?: VideoInfo | null;
  skin?: 'default' | 'exlibris';
  currentCues?: Cue[];
  sourceLang?: string;
  targetLang?: string;
}

export function ChatMessageList({
  entries,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
  skin = 'default',
  currentCues = [],
  sourceLang,
  targetLang = 'zh-CN',
}: ChatMessageListProps) {
  return (
    <>
      {entries.map((entry, index) => (
        <ChatMessageBubble
          key={`${entry.role}-${index}`}
          entry={entry}
          onSeek={onSeek}
          onConfirm={onConfirm}
          onReferenceTime={onReferenceTime}
          currentVideo={currentVideo}
          skin={skin}
          currentCues={currentCues}
          sourceLang={sourceLang}
          targetLang={targetLang}
        />
      ))}
    </>
  );
}

export function Waiting() {
  return (
    <div
      className="flex items-center gap-2 py-1 text-meta text-fg-subtle"
      data-testid="waiting-indicator"
    >
      <div className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 animate-dot-1 rounded-full bg-accent" />
        <span className="h-1.5 w-1.5 animate-dot-2 rounded-full bg-accent" />
        <span className="h-1.5 w-1.5 animate-dot-3 rounded-full bg-accent" />
      </div>
      <span>正在思考…</span>
    </div>
  );
}

export function Reasoning({
  text,
  answering,
  skin = 'default',
}: {
  text: string;
  answering: boolean;
  skin?: 'default' | 'exlibris';
}) {
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? !answering;
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [open, text]);

  return (
    <div
      className={
        skin === 'exlibris'
          ? 'overflow-hidden rounded-[4px] bg-surface text-meta'
          : 'overflow-hidden rounded-xl border border-subtle bg-accent-soft text-meta'
      }
      data-testid="reasoning-block"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-control font-medium text-fg-body transition-colors hover:text-fg"
        onClick={() => setOverride(!open)}
        data-testid="reasoning-toggle"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
        <span>{answering ? '思考过程' : '正在思考…'}</span>
        <ChevronRightIcon
          className={`ml-auto h-3.5 w-3.5 shrink-0 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          ref={bodyRef}
          className={
            skin === 'exlibris'
              ? 'max-h-40 overflow-y-auto whitespace-pre-wrap px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all text-fg-body'
              : 'max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all text-fg-body'
          }
          data-testid="reasoning-body"
        >
          {text}
        </div>
      )}
    </div>
  );
}

export function ToolStep({
  tool,
  onConfirm,
  skin = 'default',
}: {
  tool: ToolRunDisplay;
  onConfirm?: (id: string, ok: boolean) => void;
  skin?: 'default' | 'exlibris';
}) {
  const waiting = tool.status === 'confirm';
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (waiting) setOpen(true);
  }, [waiting]);

  const statusIcon =
    tool.status === 'error' ? (
      <XIcon className="h-3.5 w-3.5 text-danger" />
    ) : tool.status === 'running' ? (
      <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
    ) : waiting ? (
      <AlertCircleIcon className="h-3.5 w-3.5 text-warn" />
    ) : (
      <CheckIcon className="h-3.5 w-3.5 text-ok" />
    );

  const containerClass =
    skin === 'exlibris'
      ? `overflow-hidden rounded-[4px] text-meta transition-colors ${
          waiting
            ? 'border border-[rgb(var(--vsub-warn-rgb)/0.35)] bg-[rgb(var(--vsub-warn-rgb)/0.08)]'
            : 'bg-surface'
        }`
      : `overflow-hidden rounded-xl border text-meta transition-colors ${
          waiting
            ? 'border-amber-300 bg-amber-50/70 dark:border-amber-700/80 dark:bg-amber-950/40'
            : 'border-subtle bg-accent-soft'
        }`;

  return (
    <div className={containerClass} data-testid="tool-step">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition-colors hover:bg-accent-soft-hover"
        onClick={() => setOpen(!open)}
        data-testid="tool-step-toggle"
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{statusIcon}</span>
        <span className="truncate font-mono text-meta font-medium text-fg-body">
          {tool.display ?? tool.name}
        </span>
        <span className="truncate text-meta text-fg-subtle">
          {summarizeArgs(tool.args)}
        </span>
        <ChevronRightIcon
          className={`ml-auto h-3 w-3 shrink-0 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          className={
            skin === 'exlibris'
              ? 'space-y-1.5 px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all'
              : 'space-y-1.5 border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all'
          }
          data-testid="tool-step-details"
        >
          <Snippet label="参数" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="结果" body={tool.preview} />}
        </div>
      )}
      {waiting && (
        <div
          className={
            skin === 'exlibris'
              ? 'p-2'
              : 'border-t border-amber-200/80 p-2 dark:border-amber-800/80'
          }
          data-testid="tool-confirm-section"
        >
          <p className="text-meta leading-snug text-warn">
            {tool.write ? '这个调用会改动对方的数据，确定执行？' : '确定执行这个调用？'}
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              className="shrink-0 rounded-md border border-strong px-2.5 py-1 text-meta text-fg-body transition-colors hover:bg-surface-hover"
              onClick={() => onConfirm?.(tool.id, false)}
              data-testid="tool-confirm-reject"
            >
              拒绝
            </button>
            <button
              type="button"
              className="shrink-0 rounded-md bg-warn px-2.5 py-1 text-meta font-medium text-panel transition-opacity hover:opacity-90"
              onClick={() => onConfirm?.(tool.id, true)}
              data-testid="tool-confirm-allow"
            >
              允许
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Snippet({ label, body }: { label: string; body: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-fg-subtle">{label}</div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-meta text-fg-muted">
        {body}
      </pre>
    </div>
  );
}

export function Progress({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="space-y-1 text-meta text-fg-muted" data-testid="progress-step">
      <div>正在通读字幕 —— 第 {Math.min(done + 1, total)} 段，共 {total} 段</div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-strong">
        <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function summarizeArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const values = Object.values(parsed).filter((value) => value !== '' && value != null);
    return values.length === 0 ? '' : values.map(String).join(' → ');
  } catch {
    return raw.slice(0, 40);
  }
}

export function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
