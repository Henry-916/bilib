# vSub Agent

A Chrome MV3 extension that pulls the subtitles off whatever video you are
watching and lets you ask questions about it, jump to any moment, and get a
chapter breakdown.

Bring your own key — anything that speaks the OpenAI `chat/completions`
protocol works (OpenAI, DeepSeek, Groq, a self-hosted gateway, …).

## Running it

```bash
npm install
npm run dev        # builds to .output/chrome-mv3-dev and watches
```

Then load `.output/chrome-mv3-dev` at `chrome://extensions` with Developer mode
on. Add a model under **Settings** before using chat.

> Changing anything the manifest is generated from (permissions, entrypoint
> options in `wxt.config.ts`) needs a full **remove + re-add** of the unpacked
> extension. Chrome's "reload" button does not re-read the manifest, and the
> symptom is stale behaviour with no error.

```bash
npm test           # vitest — parsers, transcript maths, SSE/tool-call assembly
npm run compile    # tsc --noEmit
npm run build      # production build
```

## Layout

```
src/
├─ entrypoints/
│  ├─ background.ts     service worker: message router, capture, agent host
│  ├─ content.ts        ISOLATED world: finds the video, seeks it, observes media state
│  ├─ relay.content.ts  ISOLATED world: validates and relays page-bridge payloads
│  ├─ injected.ts       MAIN world: fetch/XHR hook (registered at runtime)
│  ├─ sidepanel/        the UI — chat + transcript
│  └─ options/          model and ASR settings
├─ capture/
│  ├─ index.ts          adapter dispatch
│  ├─ adapters/         youtube, bilibili
│  └─ parsers/          vtt, srt, json3, ttml, bilibili — all pure, all tested
├─ core/                transcript model, message protocol, storage
└─ llm/                 OpenAI-compatible client, tools, agent loop, prompts
```

## How subtitles are found

Tried in order, first hit wins:

1. **YouTube** — passive sniff cache first: the MAIN-world hook watches the
   player's own `timedtext` request and stores the response. The URLs are signed
   and short-lived, so intercepting is far more durable than constructing them.
   If captions were not requested yet, an active fallback reads
   `ytInitialPlayerResponse` in the page and fetches the track directly, falling
   back to a cache re-check if that yields nothing.
2. **Bilibili** — `x/web-interface/view` → `x/player/wbi/v2` → the subtitle
   file, all with cookies. Signed-out users get an empty list from the API,
   which is why the adapter checks the login state separately and the UI can
   say "sign in" rather than "no subtitles".
3. **Network sniffing** — intercepted `.vtt`/`.srt`/`.ttml`/json3 payloads in
   the session sniff cache, matched to the active tab and page URL.
4. **Generic `<track>`** — the page's own `TextTrack` cues, followed by a
   cache re-check in case activating a track triggered a network fetch.

Only 3 and 4 are site-agnostic, and they are not on by default anywhere. The
capture scripts — the MAIN-world hook (`injected.ts`), the isolated relay
(`relay.content.ts`), and the page controller (`content.ts`) — are registered
only for YouTube and Bilibili plus user-configured match patterns under
**Settings → 允许抓取的网站**. Pattern registrations are validated
individually so an invalid custom pattern never disables the built-in sites.
An extension that rewrites network primitives on every page is a much bigger ask
than this feature is worth.

To prevent leaks and runaway memory, intercepted network payloads are strictly
bounded and validated: the isolated relay verifies same-frame origin and schema
limits (1 MB body cap, bounded URLs) before forwarding to the background worker.
Entries are cached in session storage per active tab and top-level page URL,
guarded against video ID mismatches, capped at 5 entries per tab (30 globally,
5 MB total budget), and pruned after 15 minutes.

## How the agent handles long videos

Short transcripts are inlined into the system prompt. Past roughly 12k
estimated tokens they are not: the model gets `search_transcript` and
`get_transcript` instead and retrieves what it needs. That keeps long videos
affordable without depending on any particular gateway's prompt-caching
behaviour, which varies a lot across compatible endpoints.

Chapters are a separate map-reduce pass rather than a chat turn, so the
transcript windows never end up in the conversation history.

## Status

Working: subtitle capture, transcript panel with follow-along and click-to-seek,
chat with tool calling, chapter summaries. Transcripts and settings persist in
`chrome.storage.local` (LRU-bounded to 30 transcripts), while ephemeral capture
payloads stay in session storage.

Tools beyond the built-in four come from MCP servers the user configures
(Settings → MCP 服务器): Streamable HTTP, OAuth 2.1 with dynamic client
registration and PKCE, or a static bearer token. Anything that looks like it
changes data is confirmed in the chat before it runs.

Videos with no subtitles at all can be transcribed instead (off by default,
see Settings). Two ways, tried in order: on Bilibili the DASH manifest has an
audio-only track, which downloads and transcribes in one request, far faster
than real time. Everywhere else the tab audio is recorded via an offscreen
document in independent ~25-second recordings — stopped and restarted so each
slice is a self-contained audio file with valid container headers rather than an
undecodable stream chunk.

Transcription slices track the player's timeline: media events (seeking, pause,
playback rate changes) anchor each slice to its true position in the video,
scaling endpoint timestamps by the playback rate so subtitles stay aligned. Slices
are sent with end-to-end delivery acknowledgments and timeouts; stopping the
recording performs an acknowledged flush that captures the final partial slice,
drains pending transcriptions, and saves the transcript before tearing down the
offscreen document. Both modes post to an OpenAI-compatible
`/audio/transcriptions` endpoint and rely on `verbose_json` for timestamps.

Not built yet: live translation overlay.
