import { useMemo } from 'react';
import { parseTimestamp } from '@/core/transcript';
import { PlaySmallIcon } from './icons';

export interface TimestampButtonProps {
  ms: number;
  stamp: string;
  onSeek: (ms: number) => void;
  className?: string;
}

export function TimestampButton({ ms, stamp, onSeek, className = '' }: TimestampButtonProps) {
  return (
    <button
      type="button"
      className={`mx-0.5 inline-flex items-center gap-0.5 rounded-full border border-blue-200/80 bg-blue-50/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100 hover:text-blue-900 motion-safe:hover:scale-[1.03] motion-safe:active:scale-95 motion-reduce:transform-none dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/80 align-baseline ${className}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onSeek(ms);
      }}
      title={`点击跳转至 ${stamp}`}
      aria-label={`点击跳转至 ${stamp}`}
    >
      <PlaySmallIcon className="w-2 h-2 shrink-0 fill-current opacity-80" />
      <span>{stamp}</span>
    </button>
  );
}

/** Turns plain text `[12:34]` into interactive buttons that jump the player. */
export function Timestamped({ text, onSeek }: { text: string; onSeek: (ms: number) => void }) {
  const parts = useMemo(() => text.split(/(\[(?:\d+:)?\d{1,2}:\d{2}\])/g), [text]);

  return (
    <>
      {parts.map((part, i) => {
        const stamp = /^\[((?:\d+:)?\d{1,2}:\d{2})\]$/.exec(part);
        const ms = stamp ? parseTimestamp(stamp[1]!) : null;
        if (ms == null) return <span key={i}>{part}</span>;
        return <TimestampButton key={i} ms={ms} stamp={stamp![1]!} onSeek={onSeek} />;
      })}
    </>
  );
}

