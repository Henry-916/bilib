import {
  DEFAULT_SETTINGS,
  isLegacyDefaultQuickPrompts,
  type AsrSettings,
  type KnowledgeBaseSettings,
  type PromptPreset,
  type Settings,
  type SettingsPatch,
} from './messaging';
import { resolveKnowledgeRetrievalSettings } from './retrieval/embedding-profile';
import {
  videoKey,
  type Cue,
  type Tid,
  type Transcript,
  type TranscriptSource,
  type VideoInfo,
} from './transcript';

export type { SettingsPatch };

/**
 * All persistence goes through `chrome.storage.local`, never `sync`:
 * transcripts blow past sync's 8KB-per-item quota immediately, and mixing the
 * two areas is how settings silently half-save.
 */

const SETTINGS_KEY = 'settings';
const TRANSCRIPT_PREFIX = 'transcript:';
const VIDEO_PREFIX = 'video:';
const INDEX_KEY = 'transcript-index';

export const SETTINGS_SCHEMA_VERSION = 3;

export const VALID_ASR_LANGUAGES: ReadonlySet<string> = new Set<AsrSettings['language']>([
  'auto',
  'zh',
  'en',
]);

export function isValidAsrLanguage(val: unknown): val is AsrSettings['language'] {
  return typeof val === 'string' && VALID_ASR_LANGUAGES.has(val as AsrSettings['language']);
}

export interface SettingsRecord extends Settings {
  schemaVersion: number;
}

/** Keep the cache bounded — transcripts are the only thing here that grows. */
export const MAX_CACHED_TRANSCRIPTS = 30;

/* ------------------------------------------------------------- Queues */

let settingsQueue: Promise<void> = Promise.resolve();

function enqueueSettings<T>(task: () => Promise<T>): Promise<T> {
  const result = settingsQueue.then(
    () => task(),
    () => task(),
  );
  settingsQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}

let transcriptQueue: Promise<void> = Promise.resolve();

function enqueueTranscript<T>(task: () => Promise<T>): Promise<T> {
  const result = transcriptQueue.then(
    () => task(),
    () => task(),
  );
  transcriptQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}

/* ----------------------------------------------------------- Settings */

function cleanDefined<T extends object>(obj?: T): Partial<T> {
  if (!obj) return {};
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      res[k] = v;
    }
  }
  return res as Partial<T>;
}

/**
 * Hybrid retrieval fields added after settings v2: absent or malformed values
 * resolve to lexical mode with a normalized (empty) embedding endpoint, so
 * upgrading never turns remote embedding on.
 */
function normalizeKnowledgeBase(value: KnowledgeBaseSettings): KnowledgeBaseSettings {
  const resolved = resolveKnowledgeRetrievalSettings(value);
  return {
    ...value,
    autoIndex: value.autoIndex === true,
    retrievalMode: resolved.mode,
    embedding: resolved.embedding,
  };
}

/**
 * Merge a stored settings record with every current default. This is kept as
 * a pure function so migrations can be tested without a browser.
 */
export function migrateSettings(stored: Partial<SettingsRecord> | undefined): SettingsRecord {
  const isCurrentSchema =
    typeof stored?.schemaVersion === 'number' && stored.schemaVersion >= SETTINGS_SCHEMA_VERSION;

  const asr: AsrSettings = isCurrentSchema
    ? (() => {
        const cleaned = cleanDefined(stored?.asr);
        const language = isValidAsrLanguage(cleaned.language)
          ? cleaned.language
          : DEFAULT_SETTINGS.asr.language;
        return {
          ...DEFAULT_SETTINGS.asr,
          ...cleaned,
          language,
        };
      })()
    : (() => {
        const legacyLang = stored?.asr?.language;
        const language = isValidAsrLanguage(legacyLang)
          ? legacyLang
          : DEFAULT_SETTINGS.asr.language;
        return {
          ...DEFAULT_SETTINGS.asr,
          enabled: false,
          baseURL: '',
          apiKey: '',
          model: DEFAULT_SETTINGS.asr.model,
          language,
        };
      })();

  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    asr,
    chat: { ...DEFAULT_SETTINGS.chat, ...cleanDefined(stored?.chat) },
    subtitle: { ...DEFAULT_SETTINGS.subtitle, ...cleanDefined(stored?.subtitle) },
    export: { ...DEFAULT_SETTINGS.export, ...cleanDefined(stored?.export) },
    knowledgeBase: normalizeKnowledgeBase(resolveKnowledgeBase(stored)),
    providers: stored?.providers ?? DEFAULT_SETTINGS.providers,
    extraSites: stored?.extraSites ?? DEFAULT_SETTINGS.extraSites,
    mcpServers: stored?.mcpServers ?? DEFAULT_SETTINGS.mcpServers,
    quickPrompts: resolveQuickPrompts(stored?.quickPrompts),
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };
}

/**
 * Adopts the new `autoIndex` default for records written before schema 3.
 *
 * The manual 更新项目知识 button is gone, so a stored `autoIndex: false` — which
 * every pre-3 record carries, because that used to be the default — would
 * leave a project's knowledge with no way at all to follow a changed
 * transcript. Records already at schema 3 keep whatever they say, so turning
 * it off in the options page sticks.
 */
function resolveKnowledgeBase(
  stored: Partial<SettingsRecord> | undefined,
): KnowledgeBaseSettings {
  const merged = { ...DEFAULT_SETTINGS.knowledgeBase, ...cleanDefined(stored?.knowledgeBase) };
  const predatesAutoIndexDefault =
    typeof stored?.schemaVersion !== 'number' || stored.schemaVersion < 3;
  if (predatesAutoIndexDefault) {
    return { ...merged, autoIndex: DEFAULT_SETTINGS.knowledgeBase.autoIndex };
  }
  return merged;
}

/**
 * Keeps an edited prompt list, replaces an untouched one.
 *
 * Schema 3 cut the rail from six presets to three. Overwriting unconditionally
 * would throw away prompts the reader wrote; keeping the stored list
 * unconditionally would strand every existing install on the old six, since
 * the merge above has always preferred what is in storage.
 *
 * An empty list is the reader deleting every prompt, not a missing field: no
 * version ever stored `[]` by default, so only an absent list gets the presets.
 */
function resolveQuickPrompts(stored: PromptPreset[] | undefined): PromptPreset[] {
  if (!stored) return DEFAULT_SETTINGS.quickPrompts;
  if (isLegacyDefaultQuickPrompts(stored)) return DEFAULT_SETTINGS.quickPrompts;
  return stored;
}

function applySettingsPatch(current: SettingsRecord, patch: SettingsPatch): SettingsRecord {
  const next: SettingsRecord = {
    ...current,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };

  if (patch.providers !== undefined) next.providers = patch.providers;
  if (patch.activeProviderId !== undefined) next.activeProviderId = patch.activeProviderId;
  if (patch.language !== undefined) next.language = patch.language;
  if (patch.autoFetchOnLoad !== undefined) next.autoFetchOnLoad = patch.autoFetchOnLoad;
  if (patch.theme !== undefined) next.theme = patch.theme;
  if (patch.mcpServers !== undefined) next.mcpServers = patch.mcpServers;
  if (patch.extraSites !== undefined) next.extraSites = patch.extraSites;
  if (patch.quickPrompts !== undefined) next.quickPrompts = patch.quickPrompts;

  if (patch.asr) {
    const cleaned = cleanDefined(patch.asr);
    const patchedLanguage =
      cleaned.language !== undefined
        ? (isValidAsrLanguage(cleaned.language) ? cleaned.language : DEFAULT_SETTINGS.asr.language)
        : current.asr.language;
    next.asr = { ...current.asr, ...cleaned, language: patchedLanguage };
  }
  if (patch.chat) next.chat = { ...current.chat, ...cleanDefined(patch.chat) };
  if (patch.subtitle) next.subtitle = { ...current.subtitle, ...cleanDefined(patch.subtitle) };
  if (patch.export) next.export = { ...current.export, ...cleanDefined(patch.export) };
  if (patch.knowledgeBase) {
    next.knowledgeBase = normalizeKnowledgeBase({ ...current.knowledgeBase, ...cleanDefined(patch.knowledgeBase) });
  }

  return next;
}

/** Non-queued internal reader/migrator to prevent self-deadlock. */
async function internalGetSettings(): Promise<SettingsRecord> {
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<SettingsRecord> | undefined;
  const migrated = migrateSettings(stored);

  if (!stored || stored.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: migrated });
  }

  return migrated;
}

export async function getSettings(): Promise<Settings> {
  return enqueueSettings(async () => internalGetSettings());
}

export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  return enqueueSettings(async () => {
    const current = await internalGetSettings();
    const next = applySettingsPatch(current, patch);
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
}

export async function setSettings(settings: Settings): Promise<void> {
  return enqueueSettings(async () => {
    const language = isValidAsrLanguage(settings.asr?.language)
      ? settings.asr.language
      : DEFAULT_SETTINGS.asr.language;
    const record: SettingsRecord = {
      ...settings,
      asr: {
        ...settings.asr,
        language,
      },
      schemaVersion: SETTINGS_SCHEMA_VERSION,
    };
    await chrome.storage.local.set({ [SETTINGS_KEY]: record });
  });
}

export async function getActiveProvider(): Promise<Settings['providers'][number] | null> {
  const settings = await getSettings();
  const active = settings.providers.find((provider) => provider.id === settings.activeProviderId);
  return active ?? settings.providers[0] ?? null;
}

/* -------------------------------------------------------- Transcripts */

const VALID_TIDS: ReadonlySet<Tid> = new Set<Tid>(['youtube', 'bilibili', 'generic']);
const VALID_SOURCES: ReadonlySet<TranscriptSource> = new Set<TranscriptSource>([
  'native',
  'track',
  'network',
  'asr',
  'file',
  'translated',
]);

export function isValidCue(cue: unknown): cue is Cue {
  if (!cue || typeof cue !== 'object' || Array.isArray(cue)) return false;
  const c = cue as Partial<Cue>;
  return (
    typeof c.idx === 'number' &&
    Number.isFinite(c.idx) &&
    typeof c.fromMs === 'number' &&
    Number.isFinite(c.fromMs) &&
    typeof c.toMs === 'number' &&
    Number.isFinite(c.toMs) &&
    typeof c.content === 'string'
  );
}

export const transcriptKey = (tid: Tid, vid: string, lang: string): string =>
  `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:${lang}`;

export function isValidTranscript(value: unknown): value is Transcript {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const t = value as Partial<Transcript>;
  return (
    typeof t.tid === 'string' &&
    VALID_TIDS.has(t.tid as Tid) &&
    typeof t.vid === 'string' &&
    t.vid.length > 0 &&
    typeof t.source === 'string' &&
    VALID_SOURCES.has(t.source as TranscriptSource) &&
    typeof t.lang === 'string' &&
    t.lang.length > 0 &&
    typeof t.fetchedAt === 'number' &&
    Number.isFinite(t.fetchedAt) &&
    Array.isArray(t.cues) &&
    t.cues.every(isValidCue)
  );
}

interface CanonicalizeResult {
  validPayloads: Map<string, Transcript>;
  canonicalIndex: string[];
  rawIndex: unknown;
  isRawArray: boolean;
}

function canonicalizeDurableIndex(raw: Record<string, unknown>): CanonicalizeResult {
  const validPayloads = new Map<string, Transcript>();
  for (const [k, v] of Object.entries(raw)) {
    if (
      k.startsWith(TRANSCRIPT_PREFIX) &&
      isValidTranscript(v) &&
      k === transcriptKey(v.tid, v.vid, v.lang)
    ) {
      validPayloads.set(k, v);
    }
  }

  const rawIndex = raw[INDEX_KEY];
  const isRawArray = Array.isArray(rawIndex);
  const canonicalIndex: string[] = [];
  const seen = new Set<string>();

  if (isRawArray) {
    for (const item of rawIndex) {
      if (typeof item === 'string' && item.startsWith(TRANSCRIPT_PREFIX) && validPayloads.has(item)) {
        if (!seen.has(item)) {
          seen.add(item);
          canonicalIndex.push(item);
        }
      }
    }
  }

  const unindexed: Array<{ key: string; fetchedAt: number }> = [];
  for (const [k, t] of validPayloads.entries()) {
    if (!seen.has(k)) {
      unindexed.push({ key: k, fetchedAt: t.fetchedAt });
    }
  }

  unindexed.sort((a, b) => {
    if (a.fetchedAt !== b.fetchedAt) {
      return a.fetchedAt - b.fetchedAt;
    }
    return a.key.localeCompare(b.key);
  });

  for (const item of unindexed) {
    seen.add(item.key);
    canonicalIndex.push(item.key);
  }

  return { validPayloads, canonicalIndex, rawIndex, isRawArray };
}

/**
 * Internal non-queued helper that repairs the durable LRU index and evicts excess entries.
 */
async function internalRepairTranscriptIndex(): Promise<{
  canonicalIndex: string[];
  validPayloads: Map<string, Transcript>;
}> {
  const raw = await chrome.storage.local.get(null);
  const { validPayloads, canonicalIndex, rawIndex, isRawArray } = canonicalizeDurableIndex(raw);

  let toEvict: string[] = [];
  if (canonicalIndex.length > MAX_CACHED_TRANSCRIPTS) {
    const evictCount = canonicalIndex.length - MAX_CACHED_TRANSCRIPTS;
    toEvict = canonicalIndex.splice(0, evictCount);
    if (toEvict.length > 0) {
      await chrome.storage.local.remove(toEvict);
      for (const k of toEvict) {
        validPayloads.delete(k);
      }
    }
  }

  const indexChanged =
    !isRawArray ||
    (rawIndex as unknown[]).length !== canonicalIndex.length ||
    toEvict.length > 0 ||
    canonicalIndex.some((k, i) => (rawIndex as unknown[])[i] !== k);

  if (indexChanged) {
    await chrome.storage.local.set({ [INDEX_KEY]: canonicalIndex });
  }

  return { canonicalIndex, validPayloads };
}

export async function repairTranscriptIndex(): Promise<string[]> {
  return enqueueTranscript(async () => {
    const { canonicalIndex } = await internalRepairTranscriptIndex();
    return canonicalIndex;
  });
}

export async function saveTranscript(transcript: Transcript): Promise<void> {
  if (!isValidTranscript(transcript)) {
    throw new Error('Invalid transcript payload');
  }
  return enqueueTranscript(async () => {
    const raw = await chrome.storage.local.get(null);
    const { canonicalIndex } = canonicalizeDurableIndex(raw);

    const key = transcriptKey(transcript.tid, transcript.vid, transcript.lang);
    await chrome.storage.local.set({ [key]: transcript });

    const targetIndex = canonicalIndex.filter((candidate) => candidate !== key);
    targetIndex.push(key);

    if (targetIndex.length > MAX_CACHED_TRANSCRIPTS) {
      const evictCount = targetIndex.length - MAX_CACHED_TRANSCRIPTS;
      const toEvict = targetIndex.splice(0, evictCount);
      if (toEvict.length > 0) {
        await chrome.storage.local.remove(toEvict);
      }
    }

    await chrome.storage.local.set({ [INDEX_KEY]: targetIndex });
  });
}

export async function loadTranscript(
  tid: Tid,
  vid: string,
  lang?: string,
): Promise<Transcript | null> {
  if (lang) {
    const key = transcriptKey(tid, vid, lang);
    const raw = await chrome.storage.local.get(key);
    const val = raw[key];
    if (!isValidTranscript(val)) return null;
    if (key !== transcriptKey(val.tid, val.vid, val.lang)) return null;
    return val;
  }

  return enqueueTranscript(async () => {
    const { canonicalIndex, validPayloads } = await internalRepairTranscriptIndex();
    const prefix = `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:`;
    const key = [...canonicalIndex].reverse().find((candidate) => candidate.startsWith(prefix));
    if (!key) return null;

    const transcript = validPayloads.get(key) ?? null;
    if (
      transcript &&
      (transcript.tid !== tid ||
        transcript.vid !== vid ||
        key !== transcriptKey(transcript.tid, transcript.vid, transcript.lang))
    ) {
      return null;
    }
    return transcript;
  });
}

/**
 * Load the newest original (non-translated) transcript for a video from chrome.storage.local.
 *
 * Uses the repaired durable storage index/payloads to select the newest valid transcript
 * whose `source !== 'translated'`. Maintains storage serialization and repair semantics.
 */
export async function loadOriginalTranscript(
  tid: Tid,
  vid: string,
): Promise<Transcript | null> {
  return enqueueTranscript(async () => {
    const { canonicalIndex, validPayloads } = await internalRepairTranscriptIndex();
    const prefix = `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:`;
    const candidates = [...canonicalIndex].reverse().filter((candidate) => candidate.startsWith(prefix));

    for (const key of candidates) {
      const transcript = validPayloads.get(key);
      if (
        transcript &&
        transcript.tid === tid &&
        transcript.vid === vid &&
        key === transcriptKey(transcript.tid, transcript.vid, transcript.lang) &&
        transcript.source !== 'translated' &&
        Array.isArray(transcript.cues) &&
        transcript.cues.length > 0
      ) {
        return transcript;
      }
    }
    return null;
  });
}

export async function saveVideoInfo(info: VideoInfo): Promise<void> {
  await chrome.storage.local.set({
    [`${VIDEO_PREFIX}${videoKey(info.tid, info.vid)}`]: info,
  });
}

export async function loadVideoInfo(tid: Tid, vid: string): Promise<VideoInfo | null> {
  const key = `${VIDEO_PREFIX}${videoKey(tid, vid)}`;
  const raw = await chrome.storage.local.get(key);
  return (raw[key] as VideoInfo | undefined) ?? null;
}

export interface ClearTranscriptCacheOptions {
  /** Also remove cached `video:*` metadata while clearing transcript data. */
  removeVideoMetadata?: boolean;
}

/**
 * Remove every transcript cache entry, including entries not present in the
 * LRU index. Settings and all other storage namespaces are left untouched.
 */
export async function clearTranscriptCache(
  options: ClearTranscriptCacheOptions | boolean = {},
): Promise<void> {
  return enqueueTranscript(async () => {
    const removeVideos =
      typeof options === 'boolean' ? options : options.removeVideoMetadata === true;
    const keys = await cacheKeysToRemove(removeVideos);
    if (keys.length > 0) {
      await chrome.storage.local.remove(keys);
    }
  });
}

/** Remove cached video metadata without affecting transcripts or settings. */
export async function removeVideoMetadata(tid: Tid, vid: string): Promise<void> {
  await chrome.storage.local.remove(`${VIDEO_PREFIX}${videoKey(tid, vid)}`);
}

async function cacheKeysToRemove(removeVideos: boolean): Promise<string[]> {
  const raw = await chrome.storage.local.get(null);
  const keys = Object.keys(raw).filter(
    (key) => key.startsWith(TRANSCRIPT_PREFIX) || (removeVideos && key.startsWith(VIDEO_PREFIX)),
  );
  keys.push(INDEX_KEY);
  return [...new Set(keys)];
}
