export interface MediaSegmentMeta {
  segmentId: number;
  mediaStartMs: number;
  playbackRate: number;
  anchorAt?: number;
}

export interface OffStartMessage {
  type: 'OFF_START';
  runId: string;
  streamId: string;
  segment?: MediaSegmentMeta | null;
}

export interface OffStopMessage {
  type: 'OFF_STOP';
  runId: string;
  flush: boolean;
}

export interface OffRotateMessage {
  type: 'OFF_ROTATE';
  runId: string;
  expectedSegmentId?: number | null;
  next?: MediaSegmentMeta | null;
}

export interface AsrSliceMessage {
  type: 'ASR_SLICE';
  runId: string;
  segmentId?: number;
  mediaStartMs?: number;
  playbackRate?: number;
  index: number;
  startedAt: number;
  mimeType: string;
  base64: string;
  final?: boolean;
}

export type OffscreenMessage = OffStartMessage | OffStopMessage | OffRotateMessage;

export interface OffscreenStartResponse {
  ok: boolean;
  error?: string;
}

export interface OffscreenStopResponse {
  ok: boolean;
  error?: string;
  flushed?: boolean;
}

export interface OffscreenRotateResponse {
  ok: boolean;
  error?: string;
  rotated?: boolean;
  ignored?: boolean;
  activeSegmentId?: number | null;
}

export interface AsrSliceResponse {
  ok: boolean;
  error?: string;
  ignored?: boolean;
  transient?: boolean;
}

export interface SliceDeliveryResult {
  ok: boolean;
  error?: string;
  ignored?: boolean;
  transient?: boolean;
}

export type AsrMediaEventType = 'play' | 'pause' | 'seeking' | 'seeked' | 'ratechange';

export interface AsrMediaSnapshot {
  currentMs: number;
  paused: boolean;
  seeking: boolean;
  playbackRate: number;
  durationMs: number;
}

export interface AsrMediaEventMessage {
  type: 'ASR_MEDIA_EVENT';
  observerId: string;
  eventSeq: number;
  eventType: AsrMediaEventType;
  currentMs: number;
  playbackRate: number;
  paused: boolean;
  seeking: boolean;
  timestamp: number;
}
