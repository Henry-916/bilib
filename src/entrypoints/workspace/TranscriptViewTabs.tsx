import React from 'react';
import type { SubtitleViewMode, UseTranslationReturn } from '@/entrypoints/sidepanel/useTranslation';

export interface TranscriptViewTabsProps {
  translation: UseTranslationReturn;
  cuesCount: number;
  sourceLang?: string;
}

export function TranscriptViewTabs({
  translation,
  cuesCount,
  sourceLang,
}: TranscriptViewTabsProps) {
  const [requestedMode, setRequestedMode] = React.useState<'translation' | 'bilingual'>('translation');

  const handleViewModeClick = (mode: SubtitleViewMode) => {
    if (mode === 'original') {
      translation.setViewMode('original');
      return;
    }
    if (translation.translatedTranscript) {
      translation.setViewMode(mode);
      return;
    }
    setRequestedMode(mode);
    translation.setViewMode(mode);
    translation.startTranslate();
  };

  const handleCancelTranslation = () => {
    translation.abortTranslate();
    translation.setViewMode('original');
  };

  const isTranslated = Boolean(translation.translatedTranscript);

  const getTabStyle = (mode: SubtitleViewMode) => {
    const isCurrent = translation.viewMode === mode;
    const base = 'border-0 bg-transparent p-0 pb-1 font-serif text-[13px] cursor-pointer transition-colors ';
    if (isCurrent) {
      return {
        className: base + 'text-fg-strong',
        style: { boxShadow: 'inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / 0.6)' },
      };
    }
    if (mode !== 'original' && !isTranslated) {
      return {
        className: base + 'text-fg-subtle hover:text-accent',
        style: { boxShadow: 'inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / 0.22)' },
      };
    }
    return {
      className: base + 'text-fg-subtle hover:text-fg-body',
      style: undefined,
    };
  };

  const originalTab = getTabStyle('original');
  const translatedTab = getTabStyle('translation');
  const bilingualTab = getTabStyle('bilingual');

  const translateHint = isTranslated
    ? undefined
    : `还没翻译 —— 点一下会先用当前模型翻译全部 ${cuesCount} 行，译文存下来，侧边栏也能用`;

  const pendingLabel =
    translation.viewMode === 'bilingual' || requestedMode === 'bilingual' ? '双语' : '译文';

  const totalCues = translation.progress?.total ?? cuesCount;
  const doneCues = translation.progress?.done ?? 0;
  const pct = totalCues > 0 ? Math.min(100, Math.max(0, Math.round((doneCues / totalCues) * 100))) : 0;

  const footNote = React.useMemo(() => {
    if (translation.translating) {
      return 'Rendering…';
    }
    if (translation.viewMode === 'original') {
      const raw = (sourceLang || 'English').toLowerCase();
      const langLabel = raw.startsWith('zh') ? '中文' : 'English';
      return `Source · ${langLabel}`;
    }
    if (translation.viewMode === 'translation') {
      return 'Rendered · 中文';
    }
    return 'Bilingual';
  }, [translation.translating, translation.viewMode, sourceLang]);

  return (
    <div className="mt-3.5">
      <div className="flex items-baseline justify-between gap-2.5">
        <div className="flex items-baseline gap-3.5 min-w-0" role="tablist" aria-label="字幕视图">
          <button
            type="button"
            data-testid="transcript-view-original"
            role="tab"
            aria-selected={translation.viewMode === 'original'}
            onClick={() => handleViewModeClick('original')}
            className={originalTab.className}
            style={originalTab.style}
          >
            原文
          </button>
          {translation.translating ? (
            <div
              data-testid="transcript-translating"
              className="inline-flex items-center gap-1.5 font-serif text-[13px]"
            >
              <span className="text-accent-text">{pendingLabel}</span>
              <span className="font-mono text-[10px] tabular-nums text-accent-label">
                {doneCues}/{totalCues}
              </span>
              <button
                type="button"
                data-testid="transcript-translate-cancel"
                onClick={handleCancelTranslation}
                className="flex h-4 w-4 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:text-fg cursor-pointer"
                title="取消翻译"
                aria-label="取消翻译"
              >
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                data-testid="transcript-view-translated"
                role="tab"
                aria-selected={translation.viewMode === 'translation'}
                onClick={() => handleViewModeClick('translation')}
                title={translateHint}
                className={translatedTab.className}
                style={translatedTab.style}
              >
                译文
              </button>
              <button
                type="button"
                data-testid="transcript-view-bilingual"
                role="tab"
                aria-selected={translation.viewMode === 'bilingual'}
                onClick={() => handleViewModeClick('bilingual')}
                title={translateHint}
                className={bilingualTab.className}
                style={bilingualTab.style}
              >
                双语
              </button>
            </>
          )}
        </div>
        <span className="font-serif text-[10px] tracking-[0.2em] uppercase text-fg-faint shrink-0">
          {footNote}
        </span>
      </div>
      {translation.translating && (
        <div
          data-testid="transcript-translate-progress"
          className="mt-2 h-[2px] w-full overflow-hidden"
          style={{ background: 'rgb(var(--vsub-accent-rgb) / 0.14)' }}
        >
          <div
            style={{
              height: '2px',
              width: `${pct}%`,
              background: 'var(--vsub-accent)',
              transition: 'width .24s linear',
            }}
          />
        </div>
      )}
      {translation.error && (
        <div
          data-testid="transcript-translate-error"
          className="mt-1.5 rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] px-2 py-0.5 font-sans text-[11px] text-danger"
        >
          {translation.error}
        </div>
      )}
    </div>
  );
}
