import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  migrateSettings,
  getSettings,
  updateSettings,
  setSettings,
  saveTranscript,
  loadTranscript,
  loadOriginalTranscript,
  clearTranscriptCache,
  repairTranscriptIndex,
  transcriptKey,
  isValidTranscript,
  isValidCue,
  isValidAsrLanguage,
  SETTINGS_SCHEMA_VERSION,
  MAX_CACHED_TRANSCRIPTS,
  type SettingsRecord,
} from './storage';
import {
  DEFAULT_SETTINGS,
  LEGACY_QUICK_PROMPTS,
  isLegacyDefaultQuickPrompts,
  type PromptPreset,
  type Settings,
} from './messaging';
import type { Cue, Tid, Transcript } from './transcript';

function createBarrier<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('storage settings migration and update', () => {
  let mockStore: Record<string, unknown> = {};

  beforeEach(() => {
    mockStore = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === 'string') {
              return { [keys]: mockStore[keys] };
            }
            if (Array.isArray(keys)) {
              const res: Record<string, unknown> = {};
              for (const k of keys) {
                if (k in mockStore) res[k] = mockStore[k];
              }
              return res;
            }
            return { ...mockStore };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(mockStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete mockStore[k];
          }),
        },
      },
    };
  });

  it('migrateSettings migrates legacy unversioned settings with all defaults', () => {
    const legacy: Partial<SettingsRecord> = {
      providers: [
        {
          id: 'p1',
          name: 'OpenAI',
          baseURL: 'https://api.openai.com/v1',
          apiKey: 'sk-123',
          model: 'gpt-4o',
        },
      ],
      activeProviderId: 'p1',
      extraSites: ['https://example.com/*'],
    };

    const migrated = migrateSettings(legacy);
    expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(migrated.providers).toHaveLength(1);
    expect(migrated.providers[0]?.id).toBe('p1');
    expect(migrated.chat.saveHistory).toBe(true);
    expect(migrated.subtitle.bilingual).toBe(false);
    expect(migrated.export.defaultFormat).toBe('markdown');
    expect(migrated.quickPrompts.length).toBeGreaterThan(0);
  });

  it('migrates realistic legacy v1 OpenAI ASR settings to disabled Bailian defaults with durable writeback', async () => {
    mockStore['settings'] = {
      schemaVersion: 1,
      providers: [
        {
          id: 'p1',
          name: 'OpenAI',
          baseURL: 'https://api.openai.com/v1',
          apiKey: 'sk-legacy-openai-key',
          model: 'gpt-4o',
        },
      ],
      activeProviderId: 'p1',
      asr: {
        enabled: true,
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-legacy-whisper-key',
        model: 'whisper-1',
        language: 'en',
      },
      language: 'zh-CN',
      chat: { saveHistory: true, autoTitle: false },
      subtitle: { bilingual: true, targetLang: 'zh-CN', fontSize: 'base' },
      export: { defaultFormat: 'srt', includeTimestamps: true },
      knowledgeBase: { autoIndex: true },
    };

    const loaded = await getSettings();

    // Migrated ASR settings: disabled, cleared credentials, default Bailian model, language retained
    expect(loaded.asr.enabled).toBe(false);
    expect(loaded.asr.baseURL).toBe('');
    expect(loaded.asr.apiKey).toBe('');
    expect(loaded.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(loaded.asr.language).toBe('en');

    // Other settings preserved
    expect(loaded.providers).toHaveLength(1);
    expect(loaded.providers[0]?.apiKey).toBe('sk-legacy-openai-key');
    expect(loaded.activeProviderId).toBe('p1');
    expect(loaded.chat.autoTitle).toBe(false);
    expect(loaded.subtitle.fontSize).toBe('base');
    expect(loaded.export.defaultFormat).toBe('srt');
    expect(loaded.knowledgeBase.autoIndex).toBe(true);

    // Durable writeback check
    const storedDurable = mockStore['settings'] as SettingsRecord;
    expect(storedDurable.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(storedDurable.asr.enabled).toBe(false);
    expect(storedDurable.asr.baseURL).toBe('');
    expect(storedDurable.asr.apiKey).toBe('');
    expect(storedDurable.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(storedDurable.asr.language).toBe('en');
    expect(storedDurable.providers).toHaveLength(1);
  });

  it('resets legacy unversioned Whisper settings to disabled Bailian defaults with auto language when language was absent', () => {
    const legacy: Partial<SettingsRecord> = {
      asr: {
        enabled: true,
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-legacy-key',
        model: 'whisper-1',
      } as Settings['asr'],
    };

    const migrated = migrateSettings(legacy);
    expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(migrated.asr.enabled).toBe(false);
    expect(migrated.asr.baseURL).toBe('');
    expect(migrated.asr.apiKey).toBe('');
    expect(migrated.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(migrated.asr.language).toBe('auto');
  });

  describe('schema 3: the quick-prompt rail is cut from six presets to three', () => {
    /** The exact list that shipped before the trim. */
    const legacySet = (): PromptPreset[] =>
      LEGACY_QUICK_PROMPTS.map((legacy, index) => ({
        id: legacy.id,
        name: `旧 ${index}`,
        prompt: legacy.prompt,
        scope: legacy.id === 'preset-explain-selection' ? ('selection' as const) : ('video' as const),
        enabled: true,
        order: index,
      }));

    it('ships exactly three presets, all video-scoped, with no selection template left', () => {
      expect(DEFAULT_SETTINGS.quickPrompts).toHaveLength(3);
      expect(DEFAULT_SETTINGS.quickPrompts.map((p) => p.id)).toEqual([
        'preset-summary',
        'preset-explain',
        'preset-steps',
      ]);
      for (const preset of DEFAULT_SETTINGS.quickPrompts) {
        expect(preset.scope).toBe('video');
        expect(preset.enabled).toBe(true);
        // `{{selection}}` was never substituted anywhere, so no preset may carry it.
        expect(preset.prompt).not.toContain('{{selection}}');
      }
    });

    it('replaces an untouched legacy set, so an existing install stops showing six chips', () => {
      const migrated = migrateSettings({ schemaVersion: 2, quickPrompts: legacySet() });

      expect(migrated.quickPrompts).toEqual(DEFAULT_SETTINGS.quickPrompts);
      expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    });

    it('keeps a list the reader edited, even when the ids still look like defaults', () => {
      const edited = legacySet();
      edited[0]!.prompt = '按我的口味总结这个视频。';

      const migrated = migrateSettings({ schemaVersion: 2, quickPrompts: edited });

      expect(migrated.quickPrompts).toEqual(edited);
      expect(migrated.quickPrompts).toHaveLength(6);
    });

    it('keeps a hand-written list that happens to have six entries', () => {
      const mine: PromptPreset[] = LEGACY_QUICK_PROMPTS.map((_, index) => ({
        id: `mine-${index}`,
        name: `我的 ${index}`,
        prompt: `我的提示词 ${index}`,
        scope: 'video',
        enabled: true,
        order: index,
      }));

      expect(migrateSettings({ schemaVersion: 2, quickPrompts: mine }).quickPrompts).toEqual(mine);
    });

    it('falls back to the defaults only for a missing list', () => {
      expect(migrateSettings({ schemaVersion: 2 }).quickPrompts).toEqual(
        DEFAULT_SETTINGS.quickPrompts,
      );
    });

    it('keeps an emptied list, so deleting every prompt sticks', () => {
      expect(migrateSettings({ schemaVersion: 2, quickPrompts: [] }).quickPrompts).toEqual([]);
      expect(
        migrateSettings({ schemaVersion: SETTINGS_SCHEMA_VERSION, quickPrompts: [] }).quickPrompts,
      ).toEqual([]);
    });

    it('recognises the legacy set regardless of order, enabled flag, or renaming', () => {
      const shuffled = legacySet().reverse();
      shuffled[0]!.enabled = false;
      shuffled[1]!.name = '随手改了个名字';

      expect(isLegacyDefaultQuickPrompts(shuffled)).toBe(true);
      expect(isLegacyDefaultQuickPrompts(DEFAULT_SETTINGS.quickPrompts)).toBe(false);
      expect(isLegacyDefaultQuickPrompts(legacySet().slice(0, 5))).toBe(false);
    });
  });

  it('provides Alibaba Cloud Bailian Qwen Audio as default ASR model with auto language', () => {
    expect(DEFAULT_SETTINGS.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(DEFAULT_SETTINGS.asr.language).toBe('auto');
    expect(DEFAULT_SETTINGS.asr.enabled).toBe(false);
    expect(DEFAULT_SETTINGS.asr.baseURL).toBe('');
    expect(DEFAULT_SETTINGS.asr.apiKey).toBe('');

    const fromUndefined = migrateSettings(undefined);
    expect(fromUndefined.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(fromUndefined.asr.language).toBe('auto');
    expect(fromUndefined.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);

    const fromEmpty = migrateSettings({});
    expect(fromEmpty.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(fromEmpty.asr.language).toBe('auto');
    expect(fromEmpty.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
  });

  it('handles legacy records with missing or partial asr fields safely', () => {
    const withoutAsr: Partial<SettingsRecord> = {
      providers: [],
    };
    const migratedWithoutAsr = migrateSettings(withoutAsr);
    expect(migratedWithoutAsr.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(migratedWithoutAsr.asr.language).toBe('auto');
    expect(migratedWithoutAsr.asr.enabled).toBe(false);
    expect(migratedWithoutAsr.asr.baseURL).toBe('');
    expect(migratedWithoutAsr.asr.apiKey).toBe('');

    const legacyPartial: Partial<SettingsRecord> = {
      schemaVersion: 1,
      asr: {
        enabled: true,
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-old-key',
      } as Settings['asr'],
    };
    const migratedPartial = migrateSettings(legacyPartial);
    expect(migratedPartial.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(migratedPartial.asr.language).toBe('auto');
    expect(migratedPartial.asr.baseURL).toBe('');
    expect(migratedPartial.asr.apiKey).toBe('');
    expect(migratedPartial.asr.enabled).toBe(false);
  });

  it('preserves user-provided Bailian config in current schema, including partial fields and custom models', () => {
    const currentWithExplicitModel: Partial<SettingsRecord> = {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      asr: {
        enabled: true,
        baseURL: 'https://dashscope.aliyuncs.com',
        apiKey: 'sk-bailian',
        model: 'custom-bailian-asr',
        language: 'zh',
      },
    };
    const migrated = migrateSettings(currentWithExplicitModel);
    expect(migrated.asr.model).toBe('custom-bailian-asr');
    expect(migrated.asr.language).toBe('zh');
    expect(migrated.asr.baseURL).toBe('https://dashscope.aliyuncs.com');
    expect(migrated.asr.apiKey).toBe('sk-bailian');
    expect(migrated.asr.enabled).toBe(true);

    const currentPartial: Partial<SettingsRecord> = {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      asr: {
        enabled: true,
        apiKey: 'sk-user-partial',
      } as Settings['asr'],
    };
    const migratedPartial = migrateSettings(currentPartial);
    expect(migratedPartial.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(migratedPartial.asr.language).toBe('auto');
    expect(migratedPartial.asr.baseURL).toBe('');
    expect(migratedPartial.asr.apiKey).toBe('sk-user-partial');
    expect(migratedPartial.asr.enabled).toBe(true);
  });

  it('never preserves whisper-large-v3 or old OpenAI config from legacy schema versions', () => {
    const legacyWithWhisper: Partial<SettingsRecord> = {
      schemaVersion: 1,
      asr: {
        enabled: true,
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-bailian',
        model: 'whisper-large-v3',
        language: 'en',
      },
    };
    const migrated = migrateSettings(legacyWithWhisper);
    expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(migrated.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(migrated.asr.language).toBe('en');
    expect(migrated.asr.baseURL).toBe('');
    expect(migrated.asr.apiKey).toBe('');
    expect(migrated.asr.enabled).toBe(false);
  });

  it('safely normalizes unsupported or undefined language to auto across schema versions', () => {
    // Legacy with unsupported language string (e.g. 'fr')
    const legacyUnsupported = migrateSettings({
      schemaVersion: 1,
      asr: { language: 'fr' as any } as any,
    });
    expect(legacyUnsupported.asr.language).toBe('auto');

    // Legacy with undefined language
    const legacyUndefined = migrateSettings({
      schemaVersion: 1,
      asr: { language: undefined } as any,
    });
    expect(legacyUndefined.asr.language).toBe('auto');

    // Current schema with unsupported language
    const currentUnsupported = migrateSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      asr: {
        enabled: true,
        apiKey: 'sk-test',
        language: 'es' as any,
      } as any,
    });
    expect(currentUnsupported.asr.language).toBe('auto');
    expect(currentUnsupported.asr.apiKey).toBe('sk-test');

    // Valid languages ('auto', 'zh', 'en') preserved in legacy and current
    const legacyZh = migrateSettings({ schemaVersion: 1, asr: { language: 'zh' } as any });
    expect(legacyZh.asr.language).toBe('zh');

    const currentEn = migrateSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      asr: { language: 'en' } as any,
    });
    expect(currentEn.asr.language).toBe('en');
  });

  it('isValidAsrLanguage correctly recognizes auto, zh, en and rejects other values', () => {
    expect(isValidAsrLanguage('auto')).toBe(true);
    expect(isValidAsrLanguage('zh')).toBe(true);
    expect(isValidAsrLanguage('en')).toBe(true);
    expect(isValidAsrLanguage('fr')).toBe(false);
    expect(isValidAsrLanguage('')).toBe(false);
    expect(isValidAsrLanguage(undefined)).toBe(false);
    expect(isValidAsrLanguage(null)).toBe(false);
    expect(isValidAsrLanguage(123)).toBe(false);
  });

  it('saving an emptied quick prompt list survives a reload instead of restoring the presets', async () => {
    await setSettings(DEFAULT_SETTINGS);
    expect((await getSettings()).quickPrompts).toHaveLength(3);

    await updateSettings({ quickPrompts: [] });

    expect((await getSettings()).quickPrompts).toEqual([]);
  });

  it('retains Bailian default model and safe languages across partial patches without affecting Knowledge or Project settings', async () => {
    await setSettings({
      ...DEFAULT_SETTINGS,
      knowledgeBase: { autoIndex: true },
    });

    const patch1 = await updateSettings({
      asr: {
        enabled: true,
        baseURL: 'https://dashscope.aliyuncs.com',
        apiKey: 'sk-dashscope-123',
      },
    });
    expect(patch1.asr.enabled).toBe(true);
    expect(patch1.asr.baseURL).toBe('https://dashscope.aliyuncs.com');
    expect(patch1.asr.apiKey).toBe('sk-dashscope-123');
    expect(patch1.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(patch1.asr.language).toBe('auto');
    expect(patch1.knowledgeBase.autoIndex).toBe(true);

    const patch2 = await updateSettings({
      asr: { language: 'zh' },
    });
    expect(patch2.asr.language).toBe('zh');
    expect(patch2.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(patch2.asr.baseURL).toBe('https://dashscope.aliyuncs.com');
    expect(patch2.knowledgeBase.autoIndex).toBe(true);

    const patch3 = await updateSettings({
      asr: { language: 'en' },
    });
    expect(patch3.asr.language).toBe('en');
    expect(patch3.asr.model).toBe('qwen-audio-3.0-asr-flash');
    expect(patch3.knowledgeBase.autoIndex).toBe(true);

    const patch4 = await updateSettings({
      asr: { model: 'qwen-audio-turbo' },
    });
    expect(patch4.asr.model).toBe('qwen-audio-turbo');
    expect(patch4.asr.language).toBe('en');
    expect(patch4.knowledgeBase.autoIndex).toBe(true);

    const patch5 = await updateSettings({
      asr: { language: 'auto' },
    });
    expect(patch5.asr.language).toBe('auto');
    expect(patch5.asr.model).toBe('qwen-audio-turbo');
    expect(patch5.knowledgeBase.autoIndex).toBe(true);
  });

  it('upgraded settings keep Knowledge retrieval lexical until the user opts in to Hybrid', async () => {
    const legacy = migrateSettings({ schemaVersion: SETTINGS_SCHEMA_VERSION, knowledgeBase: { autoIndex: true } } as Partial<SettingsRecord>);
    expect(legacy.knowledgeBase).toEqual({
      autoIndex: true,
      retrievalMode: 'lexical',
      embedding: DEFAULT_SETTINGS.knowledgeBase.embedding,
    });
    expect(migrateSettings(undefined).knowledgeBase.retrievalMode).toBe('lexical');

    const malformed = migrateSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      knowledgeBase: { autoIndex: false, retrievalMode: 'vector', embedding: { baseURL: ' https://e.test/v1/ ', model: 'm', batchSize: -1 } },
    } as unknown as Partial<SettingsRecord>);
    expect(malformed.knowledgeBase.retrievalMode).toBe('lexical');
    expect(malformed.knowledgeBase.embedding).toMatchObject({ baseURL: 'https://e.test/v1', model: 'm', batchSize: 10, apiKey: '', dimensions: 0 });

    await setSettings({ ...DEFAULT_SETTINGS, knowledgeBase: { autoIndex: true } });
    const hybrid = await updateSettings({
      knowledgeBase: {
        retrievalMode: 'hybrid',
        embedding: { ...DEFAULT_SETTINGS.knowledgeBase.embedding!, baseURL: 'https://e.test/v1', model: 'text-embedding-3-small', minSimilarity: 0.5 },
      },
    });
    expect(hybrid.knowledgeBase).toMatchObject({ autoIndex: true, retrievalMode: 'hybrid', embedding: { model: 'text-embedding-3-small', minSimilarity: 0.5 } });
    const unrelated = await updateSettings({ asr: { language: 'zh' } });
    expect(unrelated.knowledgeBase).toEqual(hybrid.knowledgeBase);
  });

  it('getSettings auto-migrates and writes back if unversioned', async () => {
    mockStore['settings'] = {
      providers: [],
      activeProviderId: null,
      extraSites: [],
    };

    const loaded = await getSettings();
    expect(loaded.chat.saveHistory).toBe(true);
    expect((mockStore['settings'] as SettingsRecord).schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
  });

  it('updateSettings incrementally modifies sections without erasing others', async () => {
    await setSettings({
      ...DEFAULT_SETTINGS,
      providers: [
        {
          id: 'p2',
          name: 'DeepSeek',
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: 'sk-ds',
          model: 'deepseek-chat',
        },
      ],
      activeProviderId: 'p2',
    });

    const updated = await updateSettings({
      chat: { saveHistory: false, autoTitle: false },
    });

    expect(updated.chat.saveHistory).toBe(false);
    expect(updated.providers[0]?.id).toBe('p2');
    expect(updated.activeProviderId).toBe('p2');

    const readBack = await getSettings();
    expect(readBack.chat.saveHistory).toBe(false);
    expect(readBack.providers[0]?.id).toBe('p2');
  });

  it('concurrent disjoint updateSettings patches retain both values', async () => {
    const barrier = createBarrier();
    let firstSet = true;
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if (firstSet) {
        firstSet = false;
        await barrier.promise;
      }
      Object.assign(mockStore, items);
    });

    const p1 = updateSettings({ theme: 'dark' });
    const p2 = updateSettings({ autoFetchOnLoad: false });

    barrier.resolve();
    const [res1, res2] = await Promise.all([p1, p2]);

    expect(res1.theme).toBe('dark');
    expect(res2.theme).toBe('dark');
    expect(res2.autoFetchOnLoad).toBe(false);

    const stored = await getSettings();
    expect(stored.theme).toBe('dark');
    expect(stored.autoFetchOnLoad).toBe(false);
  });

  it('concurrent nested updateSettings patches retain both values', async () => {
    const barrier = createBarrier();
    let firstSet = true;
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if (firstSet) {
        firstSet = false;
        await barrier.promise;
      }
      Object.assign(mockStore, items);
    });

    const p1 = updateSettings({ chat: { saveHistory: false } });
    const p2 = updateSettings({ chat: { autoTitle: false } });

    barrier.resolve();
    const [, res2] = await Promise.all([p1, p2]);

    expect(res2.chat.saveHistory).toBe(false);
    expect(res2.chat.autoTitle).toBe(false);

    const stored = await getSettings();
    expect(stored.chat.saveHistory).toBe(false);
    expect(stored.chat.autoTitle).toBe(false);
  });

  it('migration vs update queues correctly', async () => {
    mockStore['settings'] = {
      theme: 'system',
      providers: [],
      activeProviderId: null,
    };

    const barrier = createBarrier();
    let firstSet = true;
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if (firstSet) {
        firstSet = false;
        await barrier.promise;
      }
      Object.assign(mockStore, items);
    });

    const p1 = getSettings();
    const p2 = updateSettings({ theme: 'dark' });

    barrier.resolve();
    const [s1, s2] = await Promise.all([p1, p2]);

    expect((s1 as SettingsRecord).schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(s2.theme).toBe('dark');

    const finalSettings = await getSettings();
    expect(finalSettings.theme).toBe('dark');
    expect((mockStore['settings'] as SettingsRecord).schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(finalSettings.chat.saveHistory).toBe(true);
  });

  it('full set ordering is defined and serializes with patches', async () => {
    const p1 = updateSettings({ theme: 'dark' });
    const p2 = setSettings({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      language: 'en',
    });
    const p3 = updateSettings({ autoFetchOnLoad: false });

    await Promise.all([p1, p2, p3]);

    const finalSettings = await getSettings();
    expect(finalSettings.theme).toBe('light');
    expect(finalSettings.language).toBe('en');
    expect(finalSettings.autoFetchOnLoad).toBe(false);
  });

  it('first settings set failure rejects caller without poisoning later mutations', async () => {
    let shouldFail = true;
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error('simulated disk error');
      }
      Object.assign(mockStore, items);
    });

    await expect(updateSettings({ theme: 'dark' })).rejects.toThrow('simulated disk error');

    const s2 = await updateSettings({ theme: 'light' });
    expect(s2.theme).toBe('light');

    const stored = await getSettings();
    expect(stored.theme).toBe('light');
  });
});

describe('transcript cache recovery, consistency, and LRU eviction', () => {
  let mockStore: Record<string, unknown> = {};

  beforeEach(() => {
    mockStore = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === 'string') {
              return { [keys]: mockStore[keys] };
            }
            if (Array.isArray(keys)) {
              const res: Record<string, unknown> = {};
              for (const k of keys) {
                if (k in mockStore) res[k] = mockStore[k];
              }
              return res;
            }
            return { ...mockStore };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(mockStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete mockStore[k];
          }),
        },
      },
    };
  });

  it('validates genuine cues and transcripts correctly', () => {
    const validCue: Cue = { idx: 0, fromMs: 0, toMs: 1000, content: 'test cue' };
    expect(isValidCue(validCue)).toBe(true);

    expect(isValidCue(null)).toBe(false);
    expect(isValidCue({})).toBe(false);
    expect(isValidCue({ idx: 0, fromMs: NaN, toMs: 1000, content: 'bad' })).toBe(false);
    expect(isValidCue({ idx: 0, fromMs: 0, toMs: Infinity, content: 'bad' })).toBe(false);
    expect(isValidCue({ idx: 0, fromMs: 0, toMs: 1000, content: 123 })).toBe(false);

    const validTranscript: Transcript = {
      tid: 'youtube',
      vid: 'valid-vid',
      source: 'native',
      lang: 'zh-CN',
      cues: [validCue],
      fetchedAt: 1000,
    };
    expect(isValidTranscript(validTranscript)).toBe(true);
  });

  it('rejects invalid or missing source from repair and load', async () => {
    const badSourcePayload = {
      tid: 'youtube',
      vid: 'v-bad-src',
      source: 'unsupported-source',
      lang: 'en',
      cues: [],
      fetchedAt: 100,
    };
    mockStore['transcript:youtube:v-bad-src:en'] = badSourcePayload;
    mockStore['transcript-index'] = ['transcript:youtube:v-bad-src:en'];

    const loadedDirect = await loadTranscript('youtube', 'v-bad-src', 'en');
    expect(loadedDirect).toBeNull();

    const loadedFree = await loadTranscript('youtube', 'v-bad-src');
    expect(loadedFree).toBeNull();

    const repaired = await repairTranscriptIndex();
    expect(repaired).not.toContain('transcript:youtube:v-bad-src:en');
  });

  it('rejects non-finite fetchedAt (NaN, Infinity) from repair and load', async () => {
    const nanPayload = {
      tid: 'youtube',
      vid: 'v-nan',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: NaN,
    };
    const infPayload = {
      tid: 'youtube',
      vid: 'v-inf',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: Infinity,
    };

    mockStore['transcript:youtube:v-nan:en'] = nanPayload;
    mockStore['transcript:youtube:v-inf:en'] = infPayload;
    mockStore['transcript-index'] = ['transcript:youtube:v-nan:en', 'transcript:youtube:v-inf:en'];

    expect(await loadTranscript('youtube', 'v-nan', 'en')).toBeNull();
    expect(await loadTranscript('youtube', 'v-inf', 'en')).toBeNull();
    expect(await loadTranscript('youtube', 'v-nan')).toBeNull();

    const repaired = await repairTranscriptIndex();
    expect(repaired).not.toContain('transcript:youtube:v-nan:en');
    expect(repaired).not.toContain('transcript:youtube:v-inf:en');
  });

  it('rejects malformed cue records from repair and load', async () => {
    const badCuePayload = {
      tid: 'youtube',
      vid: 'v-bad-cue',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 'not-a-number', content: 'text' }],
      fetchedAt: 100,
    };
    mockStore['transcript:youtube:v-bad-cue:en'] = badCuePayload;

    expect(await loadTranscript('youtube', 'v-bad-cue', 'en')).toBeNull();
    expect(await loadTranscript('youtube', 'v-bad-cue')).toBeNull();

    const repaired = await repairTranscriptIndex();
    expect(repaired).not.toContain('transcript:youtube:v-bad-cue:en');
  });

  it('mismatched key vs payload tid, vid, or lang is excluded from repair, direct load, and language-free load', async () => {
    // Key says vid1, but payload says vid2
    const mismatchedVidPayload: Transcript = {
      tid: 'youtube',
      vid: 'vid2',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 100,
    };
    mockStore['transcript:youtube:vid1:en'] = mismatchedVidPayload;

    // Key says en, but payload says zh-CN
    const mismatchedLangPayload: Transcript = {
      tid: 'youtube',
      vid: 'vid3',
      source: 'native',
      lang: 'zh-CN',
      cues: [],
      fetchedAt: 200,
    };
    mockStore['transcript:youtube:vid3:en'] = mismatchedLangPayload;

    // Key says youtube, but payload says bilibili
    const mismatchedTidPayload: Transcript = {
      tid: 'bilibili',
      vid: 'vid4',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 300,
    };
    mockStore['transcript:youtube:vid4:en'] = mismatchedTidPayload;

    mockStore['transcript-index'] = [
      'transcript:youtube:vid1:en',
      'transcript:youtube:vid3:en',
      'transcript:youtube:vid4:en',
    ];

    // Direct language load must reject mismatched key/payload
    expect(await loadTranscript('youtube', 'vid1', 'en')).toBeNull();
    expect(await loadTranscript('youtube', 'vid3', 'en')).toBeNull();
    expect(await loadTranscript('youtube', 'vid4', 'en')).toBeNull();

    // Language-free load must reject mismatched key/payload
    expect(await loadTranscript('youtube', 'vid1')).toBeNull();
    expect(await loadTranscript('youtube', 'vid3')).toBeNull();
    expect(await loadTranscript('youtube', 'vid4')).toBeNull();

    // Repair removes them all
    const repaired = await repairTranscriptIndex();
    expect(repaired).toHaveLength(0);
    expect(mockStore['transcript-index']).toEqual([]);
  });

  it('rejected malformed and mismatched keys do not count toward cache cap', async () => {
    // 30 valid transcripts
    for (let i = 1; i <= 30; i++) {
      const vid = `valid-${i.toString().padStart(2, '0')}`;
      const t: Transcript = {
        tid: 'youtube',
        vid,
        source: 'native',
        lang: 'en',
        cues: [],
        fetchedAt: i * 10,
      };
      mockStore[transcriptKey('youtube', vid, 'en')] = t;
    }

    // Add 10 malformed/mismatched payloads
    for (let i = 1; i <= 10; i++) {
      const key = `transcript:youtube:malformed-${i}:en`;
      mockStore[key] = {
        tid: 'youtube',
        vid: 'different-vid', // mismatched identity
        source: 'native',
        lang: 'en',
        cues: [],
        fetchedAt: 9999,
      };
    }

    delete mockStore['transcript-index'];

    const repaired = await repairTranscriptIndex();

    // None of the 30 valid transcripts were evicted; exactly 30 remain
    expect(repaired).toHaveLength(MAX_CACHED_TRANSCRIPTS);
    for (let i = 1; i <= 30; i++) {
      const vid = `valid-${i.toString().padStart(2, '0')}`;
      expect(repaired).toContain(transcriptKey('youtube', vid, 'en'));
    }
  });

  it('unindexed payloads with equal fetchedAt break ties deterministically by key order', async () => {
    const tBeta: Transcript = {
      tid: 'youtube',
      vid: 'beta',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 1000,
    };
    const tAlpha: Transcript = {
      tid: 'youtube',
      vid: 'alpha',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 1000,
    };
    const tGamma: Transcript = {
      tid: 'youtube',
      vid: 'gamma',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 1000,
    };

    mockStore[transcriptKey('youtube', 'beta', 'en')] = tBeta;
    mockStore[transcriptKey('youtube', 'alpha', 'en')] = tAlpha;
    mockStore[transcriptKey('youtube', 'gamma', 'en')] = tGamma;

    delete mockStore['transcript-index'];

    const repaired = await repairTranscriptIndex();

    // Lexicographically sorted by key because fetchedAt is equal
    expect(repaired).toEqual([
      transcriptKey('youtube', 'alpha', 'en'),
      transcriptKey('youtube', 'beta', 'en'),
      transcriptKey('youtube', 'gamma', 'en'),
    ]);
  });

  it('concurrent transcript saves retain both keys and index entries', async () => {
    const t1: Transcript = {
      tid: 'youtube',
      vid: 'vid-1',
      source: 'native',
      lang: 'zh-CN',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'cue 1' }],
      fetchedAt: 1000,
    };
    const t2: Transcript = {
      tid: 'bilibili',
      vid: 'vid-2',
      source: 'asr',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'cue 2' }],
      fetchedAt: 2000,
    };

    const barrier = createBarrier();
    let firstSet = true;
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if (firstSet) {
        firstSet = false;
        await barrier.promise;
      }
      Object.assign(mockStore, items);
    });

    const p1 = saveTranscript(t1);
    const p2 = saveTranscript(t2);

    barrier.resolve();
    await Promise.all([p1, p2]);

    const index = mockStore['transcript-index'] as string[];
    expect(index).toHaveLength(2);
    expect(index).toContain('transcript:youtube:vid-1:zh-CN');
    expect(index).toContain('transcript:bilibili:vid-2:en');

    const loaded1 = await loadTranscript('youtube', 'vid-1');
    const loaded2 = await loadTranscript('bilibili', 'vid-2');
    expect(loaded1?.vid).toBe('vid-1');
    expect(loaded2?.vid).toBe('vid-2');
  });

  it('interrupted index-set failure after payload write rejects, and restart language-free load repairs and exposes it', async () => {
    const t1: Transcript = {
      tid: 'youtube',
      vid: 'vid-interrupted',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 500, content: 'interrupted cue' }],
      fetchedAt: 5000,
    };

    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if ('transcript-index' in items) {
        throw new Error('index write failed');
      }
      Object.assign(mockStore, items);
    });

    await expect(saveTranscript(t1)).rejects.toThrow('index write failed');

    expect(mockStore['transcript:youtube:vid-interrupted:en']).toBeDefined();
    const rawIndex = (mockStore['transcript-index'] as string[] | undefined) ?? [];
    expect(rawIndex).not.toContain('transcript:youtube:vid-interrupted:en');

    vi.resetModules();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === 'string') return { [keys]: mockStore[keys] };
            return { ...mockStore };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(mockStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete mockStore[k];
          }),
        },
      },
    };

    const reimportedStorage = await import('./storage');

    const loaded = await reimportedStorage.loadTranscript('youtube', 'vid-interrupted');
    expect(loaded).not.toBeNull();
    expect(loaded?.vid).toBe('vid-interrupted');

    const repairedIndex = mockStore['transcript-index'] as string[];
    expect(repairedIndex).toContain('transcript:youtube:vid-interrupted:en');
  });

  it('compound interrupted eviction / final index write failure recovers after module restart', async () => {
    // 1. Seed exactly MAX (30) cache valid payloads and matching index
    const initialKeys: string[] = [];
    for (let i = 1; i <= MAX_CACHED_TRANSCRIPTS; i++) {
      const vid = `v${i.toString().padStart(2, '0')}`;
      const key = transcriptKey('youtube', vid, 'en');
      initialKeys.push(key);
      mockStore[key] = {
        tid: 'youtube',
        vid,
        source: 'native',
        lang: 'en',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: `c-${i}` }],
        fetchedAt: i * 10,
      } as Transcript;
    }
    mockStore['transcript-index'] = [...initialKeys];

    const oldestKey = initialKeys[0]!; // 'transcript:youtube:v01:en'

    // 2. Prepare payload 31
    const t31: Transcript = {
      tid: 'youtube',
      vid: 'v31',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'c-31' }],
      fetchedAt: 310,
    };
    const key31 = transcriptKey('youtube', 'v31', 'en');

    // 3. Let new payload write and eviction remove succeed, reject ONLY final transcript-index set
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(async (items) => {
      if ('transcript-index' in items) {
        throw new Error('disk full on final index write');
      }
      Object.assign(mockStore, items);
    });

    // 4. Assert save rejects
    await expect(saveTranscript(t31)).rejects.toThrow('disk full on final index write');

    // Verify durable state right after rejection:
    // - New payload exists
    expect(mockStore[key31]).toBeDefined();
    // - Oldest payload was evicted from storage
    expect(mockStore[oldestKey]).toBeUndefined();
    // - Index set threw, so index still has stale state (includes oldestKey, does not include key31)
    const staleIndex = mockStore['transcript-index'] as string[];
    expect(staleIndex).toContain(oldestKey);
    expect(staleIndex).not.toContain(key31);

    // 5. Preserve durable mock store, reload storage module
    vi.resetModules();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === 'string') return { [keys]: mockStore[keys] };
            return { ...mockStore };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(mockStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete mockStore[k];
          }),
        },
      },
    };

    const reimportedStorage = await import('./storage');

    // 6. Run language-free load
    const loaded31 = await reimportedStorage.loadTranscript('youtube', 'v31');

    // Assert new transcript becomes discoverable
    expect(loaded31).not.toBeNull();
    expect(loaded31?.vid).toBe('v31');

    // Assert evicted payload stays absent
    expect(mockStore[oldestKey]).toBeUndefined();
    const loadedOldest = await reimportedStorage.loadTranscript('youtube', 'v01');
    expect(loadedOldest).toBeNull();

    // Assert stale/dangling index was repaired
    const repairedIndex = mockStore['transcript-index'] as string[];
    expect(repairedIndex).not.toContain(oldestKey);
    expect(repairedIndex).toContain(key31);

    // Assert valid payloads and index are both exactly bounded at MAX (30)
    const validDurableKeys = Object.keys(mockStore).filter(
      (k) => k.startsWith('transcript:') && k !== 'transcript-index',
    );
    expect(validDurableKeys).toHaveLength(MAX_CACHED_TRANSCRIPTS);
    expect(repairedIndex).toHaveLength(MAX_CACHED_TRANSCRIPTS);

    // 7. Assert subsequent operations work
    const t32: Transcript = {
      tid: 'youtube',
      vid: 'v32',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'c-32' }],
      fetchedAt: 320,
    };
    await expect(reimportedStorage.saveTranscript(t32)).resolves.not.toThrow();

    const loaded32 = await reimportedStorage.loadTranscript('youtube', 'v32');
    expect(loaded32?.vid).toBe('v32');
  });

  it('repairs dangling, missing, duplicate, and malformed index entries while preserving order and unindexed payloads', async () => {
    const t1: Transcript = {
      tid: 'youtube',
      vid: 'v1',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 100,
    };
    const t2: Transcript = {
      tid: 'youtube',
      vid: 'v2',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 200,
    };
    const t3: Transcript = {
      tid: 'youtube',
      vid: 'v3',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 300,
    };

    mockStore['transcript:youtube:v1:en'] = t1;
    mockStore['transcript:youtube:v2:en'] = t2;
    mockStore['transcript:youtube:v3:en'] = t3;
    mockStore['transcript:youtube:corrupt:en'] = { corrupt: true };

    mockStore['transcript-index'] = [
      'transcript:youtube:v1:en',
      12345,
      null,
      'settings',
      'transcript:youtube:dangling:en',
      'transcript:youtube:corrupt:en',
      'transcript:youtube:v2:en',
      'transcript:youtube:v1:en',
    ];

    const repaired = await repairTranscriptIndex();

    expect(repaired).toEqual([
      'transcript:youtube:v1:en',
      'transcript:youtube:v2:en',
      'transcript:youtube:v3:en',
    ]);

    expect(mockStore['transcript-index']).toEqual(repaired);
  });

  it('deterministically repairs and bounds storage when valid payloads exceed MAX', async () => {
    for (let i = 1; i <= 35; i++) {
      const key = `transcript:youtube:v${i.toString().padStart(2, '0')}:en`;
      mockStore[key] = {
        tid: 'youtube',
        vid: `v${i.toString().padStart(2, '0')}`,
        source: 'native',
        lang: 'en',
        cues: [],
        fetchedAt: i * 10,
      } as Transcript;
    }

    delete mockStore['transcript-index'];

    const repaired = await repairTranscriptIndex();

    expect(repaired).toHaveLength(MAX_CACHED_TRANSCRIPTS);
    for (let i = 1; i <= 5; i++) {
      const key = `transcript:youtube:v${i.toString().padStart(2, '0')}:en`;
      expect(mockStore[key]).toBeUndefined();
      expect(repaired).not.toContain(key);
    }
    for (let i = 6; i <= 35; i++) {
      const key = `transcript:youtube:v${i.toString().padStart(2, '0')}:en`;
      expect(mockStore[key]).toBeDefined();
      expect(repaired).toContain(key);
    }
  });

  it('eviction failure rejects caller and queue later remains usable', async () => {
    for (let i = 1; i <= 30; i++) {
      const key = `transcript:youtube:v${i.toString().padStart(2, '0')}:en`;
      mockStore[key] = {
        tid: 'youtube',
        vid: `v${i.toString().padStart(2, '0')}`,
        source: 'native',
        lang: 'en',
        cues: [],
        fetchedAt: i * 10,
      } as Transcript;
    }
    mockStore['transcript-index'] = Object.keys(mockStore).filter((k) => k.startsWith('transcript:'));

    const t31: Transcript = {
      tid: 'youtube',
      vid: 'v31',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 500,
    };

    let failEviction = true;
    vi.spyOn(chrome.storage.local, 'remove').mockImplementation(async () => {
      if (failEviction) {
        failEviction = false;
        throw new Error('remove failure during eviction');
      }
    });

    await expect(saveTranscript(t31)).rejects.toThrow('remove failure during eviction');

    const t32: Transcript = {
      tid: 'youtube',
      vid: 'v32',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 600,
    };

    await expect(saveTranscript(t32)).resolves.not.toThrow();

    const loaded = await loadTranscript('youtube', 'v32');
    expect(loaded?.vid).toBe('v32');
  });

  it('serializes save and clear operations deterministically', async () => {
    const t1: Transcript = {
      tid: 'youtube',
      vid: 'v1',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 100,
    };

    // Case A: save followed by clear -> cache ends up empty
    const p1 = saveTranscript(t1);
    const p2 = clearTranscriptCache();
    await Promise.all([p1, p2]);

    const loadedA = await loadTranscript('youtube', 'v1');
    expect(loadedA).toBeNull();

    // Case B: clear followed by save -> transcript ends up in cache
    const p3 = clearTranscriptCache();
    const p4 = saveTranscript(t1);
    await Promise.all([p3, p4]);

    const loadedB = await loadTranscript('youtube', 'v1');
    expect(loadedB?.vid).toBe('v1');
  });

  it('language-specific loadTranscript remains direct and ignores index', async () => {
    const t1: Transcript = {
      tid: 'youtube',
      vid: 'v-direct',
      source: 'native',
      lang: 'fr',
      cues: [],
      fetchedAt: 100,
    };
    mockStore['transcript:youtube:v-direct:fr'] = t1;
    mockStore['transcript-index'] = 'invalid-index';

    const loaded = await loadTranscript('youtube', 'v-direct', 'fr');
    expect(loaded?.vid).toBe('v-direct');
    expect(mockStore['transcript-index']).toBe('invalid-index');
  });

  it('loadOriginalTranscript selects original when a newer translation for same video exists, and ignores translation-only', async () => {
    const original: Transcript = {
      tid: 'youtube',
      vid: 'v-hybrid',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Original English' }],
      fetchedAt: 100,
    };
    const translated: Transcript = {
      tid: 'youtube',
      vid: 'v-hybrid',
      source: 'translated',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Chinese Translation' }],
      fetchedAt: 200,
    };
    const translationOnly: Transcript = {
      tid: 'youtube',
      vid: 'v-only-trans',
      source: 'translated',
      lang: 'es',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Spanish Translation' }],
      fetchedAt: 300,
    };

    await saveTranscript(original);
    await saveTranscript(translated);
    await saveTranscript(translationOnly);

    // Generic loadTranscript selects the newest transcript (the translated one)
    const generic = await loadTranscript('youtube', 'v-hybrid');
    expect(generic?.lang).toBe('zh');
    expect(generic?.source).toBe('translated');

    // loadOriginalTranscript selects the original transcript
    const orig = await loadOriginalTranscript('youtube', 'v-hybrid');
    expect(orig).not.toBeNull();
    expect(orig?.lang).toBe('en');
    expect(orig?.source).toBe('native');
    expect(orig?.cues[0]?.content).toBe('Original English');

    // loadOriginalTranscript ignores translation-only video
    const none = await loadOriginalTranscript('youtube', 'v-only-trans');
    expect(none).toBeNull();
  });

  it('loadOriginalTranscript selects older usable original when newer empty original exists and ignores empty-only', async () => {
    const olderUsable: Transcript = {
      tid: 'youtube',
      vid: 'v-cues-check',
      source: 'native',
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Usable cue text' }],
      fetchedAt: 100,
    };
    const newerEmpty: Transcript = {
      tid: 'youtube',
      vid: 'v-cues-check',
      source: 'track',
      lang: 'fr',
      cues: [],
      fetchedAt: 200,
    };
    const emptyOnly: Transcript = {
      tid: 'youtube',
      vid: 'v-only-empty',
      source: 'native',
      lang: 'en',
      cues: [],
      fetchedAt: 300,
    };

    await saveTranscript(olderUsable);
    await saveTranscript(newerEmpty);
    await saveTranscript(emptyOnly);

    // Generic loadTranscript still returns the newest transcript (even with empty cues)
    const generic = await loadTranscript('youtube', 'v-cues-check');
    expect(generic?.lang).toBe('fr');
    expect(generic?.cues).toHaveLength(0);

    // loadOriginalTranscript skips the newer empty transcript and selects the older usable one
    const usable = await loadOriginalTranscript('youtube', 'v-cues-check');
    expect(usable).not.toBeNull();
    expect(usable?.lang).toBe('en');
    expect(usable?.source).toBe('native');
    expect(usable?.cues[0]?.content).toBe('Usable cue text');

    // loadOriginalTranscript returns null when only empty original exists
    const none = await loadOriginalTranscript('youtube', 'v-only-empty');
    expect(none).toBeNull();
  });
});
