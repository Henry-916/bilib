# Repository Instructions

## Product Scope

- The product is being narrowed to a deep Bilibili integration. New features, fixes, and design work target Bilibili first.
- YouTube and generic-site capture stay in the codebase and must keep compiling and passing tests, but are not being developed further: do not add YouTube-specific features or spend effort fixing YouTube-only capture issues unless explicitly asked.

## Project Shape

- This is a single-root npm project for a WXT React Chrome MV3 extension; there are no workspace packages.
- Source is under `src/`; `@/*` resolves to `src/*`. TypeScript extends the generated `.wxt/tsconfig.json` and enables both `strict` and `noUncheckedIndexedAccess`.
- `src/entrypoints/background.ts` is the MV3 service worker and central message router for capture, LLM, ASR, MCP, OAuth, and storage workflows. Keep durable state in `chrome.storage.local` or IndexedDB; worker memory is transient.
- `src/entrypoints/sidepanel/` and `src/entrypoints/options/` are the React UI entrypoints. `content.ts` runs in the isolated page world; `injected.ts` is dynamically registered in the page's MAIN world to hook `fetch`/XHR, which isolated scripts cannot observe.
- `src/entrypoints/offscreen/` owns tab-audio recording because the service worker has no DOM. It sends self-contained 25-second recordings to the worker—do not replace them with `MediaRecorder` timeslice chunks, which are not independently decodable files.
- `src/capture/`, `src/core/`, `src/llm/`, `src/asr/`, and `src/mcp/` contain the capture/parsing, messaging/storage/transcript, model agent, speech-to-text, and MCP/OAuth logic respectively.

## Commands

- Install with npm: `npm install`. Its `postinstall` runs `wxt prepare`, which generates `.wxt/` support files required by the typecheck/build.
- Run the extension in watch mode with `npm run dev`; load `.output/chrome-mv3-dev` as an unpacked extension at `chrome://extensions`.
- Run focused tests with `npx vitest run path/to/file.test.ts`; Vitest includes `src/**/*.test.ts` and `src/**/*.test.tsx`, using the Node environment rather than a browser/E2E environment.
- The repository's available checks are `npm run compile` (`tsc --noEmit`), `npm test` (`vitest run`), and `npm run build` (`wxt build`). Run compile and tests before the production build when validating a change.
- Use `npm run zip` only when a distributable WXT archive is needed.
- The icon is drawn in `scripts/icon.svg` (and `scripts/icon-small.svg`, a heavier version for 16/32px). Regenerate the committed PNGs with `node scripts/make-icons.mjs`; do not hand-edit the PNGs under `src/public/icon`.

## Extension Gotchas

- The manifest `key` in `wxt.config.ts` pins the extension ID (`gmeccmnimnphcgephhejabeipgedcejc`) regardless of the checkout folder; do not remove or regenerate it, or the extension loses its stored data.
- Changes to manifest inputs in `wxt.config.ts`, including permissions or entrypoint options, require removing and re-adding the unpacked extension in Chrome; Chrome reload does not re-read the generated manifest.
- Provider, ASR, and MCP settings are configured through the extension UI; no `.env` or process-environment setup is defined in the repository. No provider key is bundled.
- Keep page-level network interception scoped to the supported sites plus user-configured extra sites; the MAIN-world hook deliberately is not registered for every page.
