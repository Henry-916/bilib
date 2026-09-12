/**
 * Deadlines for the extension's outbound requests.
 *
 * Nothing here used to have one. A gateway or MCP server that accepts a
 * connection and then never answers would hang the chat turn forever: the
 * agent awaits its tool calls, no `done` or `error` is ever emitted, and the
 * side panel spins with an Abort button that aborts a controller nobody is
 * listening to.
 */

export interface Deadline {
  signal: AbortSignal;
  /** Always call this once the request has settled, or the timer leaks. */
  dispose: () => void;
  /**
   * Stops the clock but keeps the link to the caller's signal.
   *
   * For a streaming response the deadline covers reaching the headers, while
   * the caller must still be able to abort the body — disposing the whole
   * thing at that point silently disconnects Stop from the rest of the read.
   */
  clearTimer: () => void;
  /** True when this deadline, rather than the caller, caused the abort. */
  timedOut: () => boolean;
}

/**
 * A signal that aborts after `ms`, or as soon as `external` does.
 *
 * `AbortSignal.any` would do this in one line but is not available in every
 * runtime this code is built against, so the linking is explicit.
 */
export function deadline(ms: number, external?: AbortSignal): Deadline {
  const controller = new AbortController();
  let expired = false;

  const timer = setTimeout(() => {
    expired = true;
    controller.abort(new DOMException('请求超时', 'TimeoutError'));
  }, ms);

  const onExternalAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
    clearTimer: () => clearTimeout(timer),
    timedOut: () => expired,
  };
}

/**
 * Runs `fn` under a deadline, disposing of the timer whichever way it ends.
 *
 * Only for work that is entirely finished when `fn` resolves. A `fetch`
 * resolves at the *headers*, so anything that then reads the body needs
 * `withResponseDeadline` instead — disposing here unlinks the caller's signal,
 * leaving the body read with neither a timeout nor a way to cancel.
 */
export async function withDeadline<T>(
  ms: number,
  external: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
  describeTimeout: () => string,
): Promise<T> {
  const limit = deadline(ms, external);
  try {
    return await fn(limit.signal);
  } catch (error: unknown) {
    // An abort caused by our own timer should read as a timeout, not as the
    // user having cancelled — the two lead to very different next steps.
    if (limit.timedOut()) throw new Error(describeTimeout());
    throw error;
  } finally {
    limit.dispose();
  }
}

/**
 * The same, for a request whose body is read after the headers arrive.
 *
 * The deadline covers the whole exchange, and the caller's abort stays linked
 * for the body read too — a server that sends headers and then stalls would
 * otherwise hang forever with nothing able to interrupt it.
 */
export async function withResponseDeadline<T>(
  ms: number,
  external: AbortSignal | undefined,
  send: (signal: AbortSignal) => Promise<Response>,
  read: (response: Response) => Promise<T>,
  describeTimeout: () => string,
): Promise<T> {
  const limit = deadline(ms, external);
  try {
    const response = await send(limit.signal);
    return await read(response);
  } catch (error: unknown) {
    if (limit.timedOut()) throw new Error(describeTimeout());
    throw error;
  } finally {
    limit.dispose();
  }
}

/**
 * Headers must arrive within this; the body may then stream for as long as it
 * likes. Generous on purpose: plenty of proxies buffer the response until the
 * model's first token, so a reasoning model that thinks for a while would trip
 * a tighter budget and be reported as an unreachable endpoint.
 */
export const RESPONSE_HEADER_TIMEOUT_MS = 180_000;
/** A stream that goes this long without a byte is treated as dead. */
export const STREAM_IDLE_TIMEOUT_MS = 120_000;
/** One JSON-RPC round trip to an MCP server. */
export const MCP_REQUEST_TIMEOUT_MS = 60_000;
/** OAuth discovery, registration and token exchange. */
export const OAUTH_REQUEST_TIMEOUT_MS = 30_000;
/** One 25-second audio slice, which should come back quickly or not at all. */
export const TRANSCRIBE_SLICE_TIMEOUT_MS = 180_000;

/**
 * Deadline for Bilibili JSON API response headers (view, player, nav, playurl DASH manifest).
 * 10 seconds is ample time for metadata JSON endpoints to begin responding.
 */
export const BILIBILI_API_HEADER_TIMEOUT_MS = 10_000;

/**
 * Deadline for Bilibili JSON API response body streaming/reading.
 * 10 seconds allows small JSON bodies to be received without hanging indefinitely.
 */
export const BILIBILI_API_BODY_TIMEOUT_MS = 10_000;

/**
 * Deadline for Bilibili audio download HTTP response headers (initial connection and TTFB).
 * 30 seconds allows CDN edge nodes to connect and send headers; failing faster than generic
 * LLM timeouts allows switching to backup CDN mirrors or falling back to tab recording before
 * the user gives up on the task.
 */
export const AUDIO_DOWNLOAD_HEADER_TIMEOUT_MS = 30_000;

/**
 * Idle timeout while streaming the audio response body.
 * If no chunk arrives within 15 seconds, the CDN connection has stalled and the download
 * fails fast to try backup mirrors or fall back to playback recording.
 */
export const AUDIO_DOWNLOAD_BODY_IDLE_TIMEOUT_MS = 15_000;

/**
 * A whole downloaded audio track, which is the *point* of that path: a
 * forty-minute upload plus recognition routinely runs past the slice budget,
 * and timing it out silently demoted the fast path to recording the tab in
 * real time — forty minutes for a job that takes a couple.
 */
export const TRANSCRIBE_FILE_TIMEOUT_MS = 20 * 60_000;
