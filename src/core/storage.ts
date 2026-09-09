import { DEFAULT_SETTINGS, type Settings } from './messaging';
import { videoKey, type Tid, type Transcript, type VideoInfo } from './transcript';

/**
 * All persistence goes through `chrome.storage.local`, never `sync`:
 * transcripts blow past sync's 8KB-per-item quota immediately, and mixing the
 * two areas is how settings silently half-save.
 */

const SETTINGS_KEY = 'settings';
const TRANSCRIPT_PREFIX = 'transcript:';
const VIDEO_PREFIX = 'video:';
const INDEX_KEY = 'transcript-index';

export const SETTINGS_SCHEMA_VERSION = 1;

export interface SettingsRecord extends Settings {
  schemaVersion: number;
}

/** Keep the cache bounded — transcripts are the only thing here that grows. */
const MAX_CACHED_TRANSCRIPTS = 30;

/**
 * Merge a stored settings record with every current default. This is kept as
 * a pure function so migrations can be tested without a browser.
 */
export function migrateSettings(stored: Partial<SettingsRecord> | undefined): SettingsRecord {
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    asr: { ...DEFAULT_SETTINGS.asr, ...stored?.asr },
    chat: { ...DEFAULT_SETTINGS.chat, ...stored?.chat },
    subtitle: { ...DEFAULT_SETTINGS.subtitle, ...stored?.subtitle },
    export: { ...DEFAULT_SETTINGS.export, ...stored?.export },
    knowledgeBase: { ...DEFAULT_SETTINGS.knowledgeBase, ...stored?.knowledgeBase },
    providers: stored?.providers ?? DEFAULT_SETTINGS.providers,
    extraSites: stored?.extraSites ?? DEFAULT_SETTINGS.extraSites,
    mcpServers: stored?.mcpServers ?? DEFAULT_SETTINGS.mcpServers,
    quickPrompts:
      stored?.quickPrompts && stored.quickPrompts.length > 0
        ? stored.quickPrompts
        : DEFAULT_SETTINGS.quickPrompts,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };
}

export async function getSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<SettingsRecord> | undefined;
  const migrated = migrateSettings(stored);

  if (!stored || stored.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: migrated });
  }

  return migrated;
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const next: SettingsRecord = {
    ...current,
    ...patch,
    asr: patch.asr ? { ...current.asr, ...patch.asr } : current.asr,
    chat: patch.chat ? { ...current.chat, ...patch.chat } : current.chat,
    subtitle: patch.subtitle ? { ...current.subtitle, ...patch.subtitle } : current.subtitle,
    export: patch.export ? { ...current.export, ...patch.export } : current.export,
    knowledgeBase: patch.knowledgeBase
      ? { ...current.knowledgeBase, ...patch.knowledgeBase }
      : current.knowledgeBase,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };

  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function setSettings(settings: Settings): Promise<void> {
  const record: SettingsRecord = {
    ...settings,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: record });
}

export async function getActiveProvider(): Promise<Settings['providers'][number] | null> {
  const settings = await getSettings();
  const active = settings.providers.find((provider) => provider.id === settings.activeProviderId);
  return active ?? settings.providers[0] ?? null;
}

const transcriptKey = (tid: Tid, vid: string, lang: string): string =>
  `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:${lang}`;

export async function saveTranscript(transcript: Transcript): Promise<void> {
  const key = transcriptKey(transcript.tid, transcript.vid, transcript.lang);
  await chrome.storage.local.set({ [key]: transcript });
  await touchIndex(key);
}

export async function loadTranscript(
  tid: Tid,
  vid: string,
  lang?: string,
): Promise<Transcript | null> {
  if (lang) {
    const key = transcriptKey(tid, vid, lang);
    const raw = await chrome.storage.local.get(key);
    return (raw[key] as Transcript | undefined) ?? null;
  }

  // No language asked for: return whichever track for this video was stored last.
  const prefix = `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:`;
  const index = await readIndex();
  const key = [...index].reverse().find((candidate) => candidate.startsWith(prefix));
  if (!key) return null;

  const raw = await chrome.storage.local.get(key);
  return (raw[key] as Transcript | undefined) ?? null;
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
  const removeVideos =
    typeof options === 'boolean' ? options : options.removeVideoMetadata === true;
  const keys = await cacheKeysToRemove(removeVideos);
  await chrome.storage.local.remove(keys);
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

async function readIndex(): Promise<string[]> {
  const raw = await chrome.storage.local.get(INDEX_KEY);
  return (raw[INDEX_KEY] as string[] | undefined) ?? [];
}

/** Move `key` to the end of the LRU list and evict anything past the cap. */
async function touchIndex(key: string): Promise<void> {
  const index = (await readIndex()).filter((candidate) => candidate !== key);
  index.push(key);

  const evicted = index.splice(0, Math.max(0, index.length - MAX_CACHED_TRANSCRIPTS));
  if (evicted.length > 0) await chrome.storage.local.remove(evicted);
  await chrome.storage.local.set({ [INDEX_KEY]: index });
}
