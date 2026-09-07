# Repository Instructions

## Project Shape

- This is a single-root npm project for a WXT React Chrome MV3 extension; there are no workspace packages.
- Source is under `src/`; `@/*` resolves to `src/*` and TypeScript extends the generated `.wxt/tsconfig.json`.
- `src/entrypoints/background.ts` is the MV3 service worker and central message router for capture, LLM, ASR, MCP, OAuth, and storage workflows.
- `src/entrypoints/sidepanel/` and `src/entrypoints/options/` are the React UI entrypoints; `content.ts` runs in the isolated page world, while `injected.ts` runs in the page's MAIN world for network hooks.
- `src/entrypoints/offscreen/` owns tab-audio recording because the service worker has no DOM; recordings are processed in 25-second slices.
- `src/capture/`, `src/core/`, `src/llm/`, `src/asr/`, and `src/mcp/` contain the capture/parsing, messaging/storage/transcript, model agent, speech-to-text, and MCP/OAuth logic respectively.

## Commands

- Install with npm: `npm install`. Its `postinstall` runs `wxt prepare`, which generates `.wxt/` support files required by the typecheck/build.
- Run the extension in watch mode with `npm run dev`; load `.output/chrome-mv3-dev` as an unpacked extension at `chrome://extensions`.
- Run focused tests with `npx vitest run path/to/file.test.ts`; Vitest only includes `src/**/*.test.ts` and uses the Node environment, not a browser/E2E environment.
- The repository's available checks are `npm run compile` (`tsc --noEmit`), `npm test` (`vitest run`), and `npm run build` (`wxt build`). Run compile and tests before the production build when validating a change.
- Use `npm run zip` only when a distributable WXT archive is needed.
- Regenerate committed extension icons with `node scripts/make-icons.mjs`; do not hand-edit the generated PNGs under `src/public/icon`.

## Extension Gotchas

- Changes to manifest inputs in `wxt.config.ts`, including permissions or entrypoint options, require removing and re-adding the unpacked extension in Chrome; Chrome reload does not re-read the generated manifest.
- The background service worker can be evicted, so durable runtime state belongs in `chrome.storage.local`, not service-worker module memory.
- Provider, ASR, and MCP settings are configured through the extension UI; no `.env` or process-environment setup is defined in the repository. No provider key is bundled.
