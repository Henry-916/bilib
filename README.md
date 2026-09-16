# vSub Agent

A Chrome MV3 extension that extracts subtitles with built-in support for
YouTube and Bilibili, plus generic `<track>` and network-sniffing fallbacks on
user-configured extra sites. It lets you ask questions about the video, jump to
any moment, and get a chapter breakdown.

Bring your own key — anything that speaks the OpenAI `chat/completions`
protocol works (OpenAI, DeepSeek, Groq, a self-hosted gateway, …).

## Running it

```bash
npm install        # installs dependencies and runs wxt prepare to generate .wxt/ support files
npm run dev        # builds to .output/chrome-mv3-dev and watches for changes
```

Then load `.output/chrome-mv3-dev` at `chrome://extensions` with Developer mode
on. Add a model under **Settings** before using chat.

> Changing anything the manifest is generated from (permissions, entrypoint
> options in `wxt.config.ts`) needs a full **remove + re-add** of the unpacked
> extension. Chrome's "reload" button does not re-read the manifest, and the
> symptom is stale behaviour with no error.

```bash
npm test           # runs Vitest unit/integration tests once
npm run test:watch # interactive Vitest watcher
npm run compile    # tsc --noEmit
npm run build      # creates production build in .output/chrome-mv3
npm run zip        # packages the extension into a distributable zip archive
```

## Layout

```
src/
├─ entrypoints/
│  ├─ background.ts     service worker: message router, capture, agent host
│  ├─ content.ts        ISOLATED world: finds the video, seeks it, observes media state
│  ├─ relay.content.ts  ISOLATED world: validates and relays page-bridge payloads
│  ├─ injected.ts       MAIN world: fetch/XHR hook (registered at runtime)
│  ├─ sidepanel/        the UI — chat, transcript, and batch translation
│  ├─ options/          settings UI (model, ASR, MCP, site permissions)
│  ├─ workspace/        full-tab UI for projects, sources, and knowledge indexing
│  ├─ offscreen/        offscreen document for tab-audio recording
│  └─ oauth-callback/   OAuth 2.1 redirect handler for MCP authorization
├─ capture/
│  ├─ index.ts          adapter dispatch
│  ├─ adapters/         youtube, bilibili
│  └─ parsers/          vtt, json3, ttml, bilibili — pure, tested caption parsers
├─ core/                transcript model, message protocol, settings/cache storage,
│                       and IndexedDB repositories (conversations, projects, knowledge)
├─ asr/                 speech-to-text session coordination and audio slicing
├─ mcp/                 MCP client, OAuth 2.1 with PKCE, and tool mediation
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
3. **Network sniffing** — intercepted subtitle payloads in the session sniff
   cache, matched to the active tab and page URL.
4. **Generic `<track>`** — the page's own `TextTrack` cues, followed by a
   cache re-check in case activating a track triggered a network fetch.

Only 3 and 4 are site-agnostic, and they are not on by default anywhere. The
capture scripts — the MAIN-world hook (`injected.ts`), the isolated relay
(`relay.content.ts`), and the page controller (`content.ts`) — are injected
only on built-in supported sites:

- `https://*.youtube.com/*`
- `https://*.youtube-nocookie.com/*`
- `https://*.bilibili.com/*`

plus user-configured extra sites under **Settings → 允许抓取的网站**. When adding an
extra site, any input — a bare host (`example.com`), a scheme with host
(`https://example.com`), or a full URL (`https://example.com/watch?v=123`) — is
stripped of any leading `www.` and normalized to `https://*.host/*`. This widens
scope to all subdomains and paths, which is necessary because single-page
applications navigate without full page reloads.

Pattern registrations are validated individually so an invalid custom pattern
never disables the built-in sites. Hooking `fetch` and `XMLHttpRequest` in the
page realm across all web browsing would create severe performance, privacy,
and stability risks; keeping injection strictly scoped preserves safety.

To prevent leaks and runaway memory, intercepted network payloads are strictly
bounded and validated: the isolated relay verifies same-frame origin and schema
limits (1 MB body cap, bounded URLs) before forwarding to the background worker.
Entries are cached in session storage per active tab and top-level page URL,
guarded against video ID mismatches, capped at 5 entries per tab (30 globally,
5 MB total budget), and pruned after 15 minutes.

## How the agent handles long videos

Short transcripts are inlined into the system prompt when estimated at or under
12,000 tokens (`INLINE_TOKEN_BUDGET`). Above 12,000 estimated tokens they are
omitted: the model gets `search_transcript` and `get_transcript` tools instead
and retrieves what it needs. That keeps long videos affordable without
depending on any particular gateway's prompt-caching behaviour, which varies a
lot across compatible endpoints.

Chapters are a separate map-reduce pass rather than a chat turn, so the
transcript windows never end up in the conversation history.

## Status

Working:
- **Subtitle capture**: YouTube, Bilibili, and user-configured sites via generic
  `<track>` elements or network sniffing.
- **Transcript panel**: interactive transcript with real-time follow-along and
  click-to-seek.
- **Batch translation**: sidepanel translation with original, translation, and
  bilingual viewing modes (not a live in-page overlay).
- **Chat & chapters**: OpenAI-compatible chat with tool calling and map-reduce
  chapter breakdowns.
- **Workspace & projects**: dedicated full-tab Workspace to organize video
  sources into projects, maintain project-scoped conversations, and
  automatically index transcripts into knowledge chunks for multi-source
  retrieval (`search_knowledge`, `get_knowledge_chunk`).
- **Storage architecture**:
  - `chrome.storage.local`: extension settings and an LRU-bounded cache of up to
    30 recent transcripts.
  - `chrome.storage.session`: ephemeral network sniff cache.
  - IndexedDB (`vsub-agent`): durable storage for conversations, messages,
    imported video transcripts, projects, sources, and indexed knowledge
    documents and chunks.
- **MCP tools**: extensible tool support via user-configured MCP servers
  (Settings → MCP 服务器) with Streamable HTTP, OAuth 2.1 (dynamic client
  registration and PKCE), or static bearer tokens; write operations require
  chat confirmation.
- **Speech-to-text (ASR)**: optional transcription for videos lacking subtitles
  (off by default, see Settings). Two ways: on Bilibili the DASH manifest has an
  audio-only track that downloads and transcribes in one request; elsewhere the
  tab audio is recorded via an offscreen document in independent ~25-second
  recordings with valid container headers, anchored to media playback events and
  timeline positions, with an acknowledged flush on stop. Both post to an
  OpenAI-compatible `/audio/transcriptions` endpoint using `verbose_json`.

Not built yet:
- Live in-page translation overlay on the video player.
