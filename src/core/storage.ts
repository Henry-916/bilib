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

/** Keep the cache bounded — transcripts are the only thing here that grows. */
const MAX_CACHED_TRANSCRIPTS = 30;

export async function getSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<Settings> | undefined;
  // Merge rather than replace so a settings field added in a later version
  // does not read back as undefined for existing users.
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    asr: { ...DEFAULT_SETTINGS.asr, ...stored?.asr },
    providers: stored?.providers ?? DEFAULT_SETTINGS.providers,
    extraSites: stored?.extraSites ?? DEFAULT_SETTINGS.extraSites,
    mcpServers: stored?.mcpServers ?? DEFAULT_SETTINGS.mcpServers,
  };
}

export async function setSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function getActiveProvider() {
  const settings = await getSettings();
  const active = settings.providers.find((p) => p.id === settings.activeProviderId);
  return active ?? settings.providers[0] ?? null;
}

const transcriptKey = (tid: Tid, vid: string, lang: string) =>
  `${TRANSCRIPT_PREFIX}${videoKey(tid, vid)}:${lang}`;

export async function saveTranscript(t: Transcript): Promise<void> {
  const key = transcriptKey(t.tid, t.vid, t.lang);
  await chrome.storage.local.set({ [key]: t });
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
  const key = [...index].reverse().find((k) => k.startsWith(prefix));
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

async function readIndex(): Promise<string[]> {
  const raw = await chrome.storage.local.get(INDEX_KEY);
  return (raw[INDEX_KEY] as string[] | undefined) ?? [];
}

/** Move `key` to the end of the LRU list and evict anything past the cap. */
async function touchIndex(key: string): Promise<void> {
  const index = (await readIndex()).filter((k) => k !== key);
  index.push(key);

  const evicted = index.splice(0, Math.max(0, index.length - MAX_CACHED_TRANSCRIPTS));
  if (evicted.length > 0) await chrome.storage.local.remove(evicted);
  await chrome.storage.local.set({ [INDEX_KEY]: index });
}
