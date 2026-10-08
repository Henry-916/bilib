import { useMemo } from 'react';
import { rippleFrom } from '@/ui/motion';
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
      className={`mx-0.5 inline-flex items-center gap-0.5 rounded-full border border-accent-soft bg-accent-soft px-1.5 py-[1px] align-[1px] font-mono text-[11.5px] font-medium leading-[1.4] tabular-nums text-accent-text transition-colors hover:bg-accent-soft-hover motion-safe:active:scale-95 motion-reduce:transform-none ${className}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        rippleFrom(e.currentTarget);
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

