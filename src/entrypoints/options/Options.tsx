import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, send, type Provider, type Settings, type Theme } from '@/core/messaging';
import { useTheme } from '@/ui/useTheme';

/** Handy starting points; every field stays editable. */
const PRESETS: Array<Pick<Provider, 'name' | 'baseURL' | 'model'>> = [
  { name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
];

export function Options() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [saved, setSaved] = useState(false);
  const [, applyTheme] = useTheme();

  useEffect(() => {
    void send({ type: 'GET_SETTINGS' }).then(setSettings);
  }, []);

  const update = (patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    setSaved(false);
  };

  const save = async () => {
    await send({ type: 'SET_SETTINGS', settings });
    setSaved(true);
  };

  const addProvider = (preset?: (typeof PRESETS)[number]) => {
    const provider: Provider = {
      id: crypto.randomUUID(),
      name: preset?.name ?? 'Custom',
      baseURL: preset?.baseURL ?? '',
      apiKey: '',
      model: preset?.model ?? '',
    };
    update({
      providers: [...settings.providers, provider],
      activeProviderId: settings.activeProviderId ?? provider.id,
    });
  };

  const patchProvider = (id: string, patch: Partial<Provider>) => {
    update({ providers: settings.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  };

  const removeProvider = (id: string) => {
    const providers = settings.providers.filter((p) => p.id !== id);
    update({
      providers,
      activeProviderId: settings.activeProviderId === id ? (providers[0]?.id ?? null) : settings.activeProviderId,
    });
  };

  return (
    <div className="min-h-screen bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <div className="mx-auto max-w-2xl space-y-8 p-6">
      <header>
        <h1 className="text-xl font-semibold">vSub Agent</h1>
        <p className="mt-1 text-neutral-500 dark:text-neutral-400">
          Bring your own key. Anything speaking the OpenAI <code>chat/completions</code> protocol works.
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-medium">Models</h2>

        {settings.providers.length === 0 && (
          <p className="text-neutral-500 dark:text-neutral-400">No model configured yet — add one to enable chat.</p>
        )}

        {settings.providers.map((provider) => (
          <div
            key={provider.id}
            className="space-y-2 rounded border border-neutral-300 p-3 dark:border-neutral-700"
          >
            <div className="flex items-center gap-2">
              <input
                type="radio"
                name="active"
                checked={settings.activeProviderId === provider.id}
                onChange={() => update({ activeProviderId: provider.id })}
                title="Use this model"
              />
              <input
                className="flex-1 rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
                value={provider.name}
                onChange={(e) => patchProvider(provider.id, { name: e.target.value })}
                placeholder="Name"
              />
              <button
                className="text-xs text-red-600 hover:underline dark:text-red-400"
                onClick={() => removeProvider(provider.id)}
              >
                Remove
              </button>
            </div>

            <Field label="Base URL">
              <input
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={provider.baseURL}
                onChange={(e) => patchProvider(provider.id, { baseURL: e.target.value })}
                placeholder="https://api.openai.com/v1"
              />
            </Field>
            <Field label="API key">
              <input
                type="password"
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={provider.apiKey}
                onChange={(e) => patchProvider(provider.id, { apiKey: e.target.value })}
                placeholder="sk-…"
              />
            </Field>
            <Field label="Model">
              <input
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={provider.model}
                onChange={(e) => patchProvider(provider.id, { model: e.target.value })}
              />
            </Field>
          </div>
        ))}

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.name}
              className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
              onClick={() => addProvider(preset)}
            >
              + {preset.name}
            </button>
          ))}
          <button
            className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
            onClick={() => addProvider()}
          >
            + Custom
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">
          Speech recognition <span className="text-xs font-normal text-neutral-500">(optional)</span>
        </h2>
        <p className="text-neutral-500 dark:text-neutral-400">
          Off by default. Only needed for videos that carry no subtitles at all; transcription is
          not implemented yet, so this just stores the endpoint for now.
        </p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.asr.enabled}
            onChange={(e) => update({ asr: { ...settings.asr, enabled: e.target.checked } })}
          />
          Enable
        </label>
        {settings.asr.enabled && (
          <div className="space-y-2 rounded border border-neutral-300 p-3 dark:border-neutral-700">
            <Field label="Base URL">
              <input
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={settings.asr.baseURL}
                onChange={(e) => update({ asr: { ...settings.asr, baseURL: e.target.value } })}
                placeholder="https://api.groq.com/openai/v1"
              />
            </Field>
            <Field label="API key">
              <input
                type="password"
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={settings.asr.apiKey}
                onChange={(e) => update({ asr: { ...settings.asr, apiKey: e.target.value } })}
              />
            </Field>
            <Field label="Model">
              <input
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={settings.asr.model}
                onChange={(e) => update({ asr: { ...settings.asr, model: e.target.value } })}
              />
            </Field>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="font-medium">General</h2>
        <Field label="Language">
          <select
            className="rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
            value={settings.language}
            onChange={(e) => update({ language: e.target.value as Settings['language'] })}
          >
            <option value="zh-CN">中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label="Appearance">
          <select
            className="rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
            value={settings.theme}
            onChange={(e) => {
              const theme = e.target.value as Theme;
              // Applied at once rather than on Save — a colour scheme you
              // cannot see until you commit it is a bad way to pick one.
              applyTheme(theme);
              update({ theme });
            }}
          >
            <option value="system">Follow system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Field>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.autoFetchOnLoad}
            onChange={(e) => update({ autoFetchOnLoad: e.target.checked })}
          />
          Fetch subtitles automatically when the side panel opens
        </label>
      </section>

      <div className="flex items-center gap-3">
        <button className="rounded bg-blue-600 px-4 py-1.5 text-white hover:bg-blue-500" onClick={() => void save()}>
          Save
        </button>
        {saved && <span className="text-xs text-green-600 dark:text-green-400">Saved</span>}
      </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-xs text-neutral-500 dark:text-neutral-400">{label}</span>
      {children}
    </label>
  );
}
