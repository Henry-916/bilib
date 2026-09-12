import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  migrateSettings,
  getSettings,
  updateSettings,
  setSettings,
  SETTINGS_SCHEMA_VERSION,
  type SettingsRecord,
} from './storage';
import { DEFAULT_SETTINGS, type Settings } from './messaging';

describe('storage settings migration and update', () => {
  let mockStore: Record<string, unknown> = {};

  beforeEach(() => {
    mockStore = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[]) => {
            if (typeof keys === 'string') {
              return { [keys]: mockStore[keys] };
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
      providers: [{ id: 'p1', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', apiKey: 'sk-123', model: 'gpt-4o' }],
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

  it('defaults the ASR language to auto for settings saved before it existed', () => {
    // The hint used to be derived from the subtitle-language preference, so an
    // English video recorded under a Chinese preference told the endpoint the
    // audio was Chinese. `auto` sends no hint at all.
    const legacy: Partial<SettingsRecord> = {
      asr: { enabled: true, baseURL: 'https://api.example/v1', apiKey: 'k', model: 'whisper-1' } as Settings['asr'],
    };

    const migrated = migrateSettings(legacy);
    expect(migrated.asr.language).toBe('auto');
    // The rest of the section survives the migration.
    expect(migrated.asr.enabled).toBe(true);
    expect(migrated.asr.model).toBe('whisper-1');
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
      providers: [{ id: 'p2', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-ds', model: 'deepseek-chat' }],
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
});

