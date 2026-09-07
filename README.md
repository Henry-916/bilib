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
│  ├─ content.ts        ISOLATED world: finds the video, seeks it, relays captures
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

1. **YouTube** — a MAIN-world hook watches the player's own `timedtext`
   request and reads the response. The URLs are signed and short-lived, so
   intercepting is far more durable than constructing them. If the player never
   requests captions (the user never turned them on), an active fallback reads
   `ytInitialPlayerResponse` and fetches the track directly.
2. **Bilibili** — `x/web-interface/view` → `x/player/wbi/v2` → the subtitle
   file, all with cookies. Signed-out users get an empty list from the API,
   which is why the adapter checks the login state separately and the UI can
   say "sign in" rather than "no subtitles".
3. **Generic `<track>`** — the page's own `TextTrack` cues.
4. **Network sniffing** — anything `.vtt`/`.srt`/`.ttml`/json3-shaped that the
   page fetched, caught by the same MAIN-world hook.

Only 3 and 4 are site-agnostic, and they are not on by default anywhere. Both
capture scripts — including the MAIN-world hook, which patches `fetch` and
`XMLHttpRequest` in the page's own realm — are registered for YouTube and
Bilibili plus whatever the user adds under **Settings → 允许抓取的网站**. An
extension that rewrites the network primitives of every page you visit is a
much bigger ask than this feature is worth.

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
chat with tool calling, chapter summaries.

Tools beyond the built-in four come from MCP servers the user configures
(Settings → MCP 服务器): Streamable HTTP, OAuth 2.1 with dynamic client
registration and PKCE, or a static bearer token. Anything that looks like it
changes data is confirmed in the chat before it runs.

Videos with no subtitles at all can be transcribed instead (off by default,
see Settings). Two ways, tried in order: on Bilibili the DASH manifest has an
audio-only track, which downloads and transcribes in one request, far faster
than real time; everywhere else the tab is recorded as it plays, 25 seconds at
a time, which takes exactly as long as the video does. Both post to an
OpenAI-compatible /audio/transcriptions endpoint and rely on verbose_json for
the segment timestamps.

Not built yet: live translation overlay.
