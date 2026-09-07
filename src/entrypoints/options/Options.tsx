import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, send, type Provider, type Settings, type Theme } from '@/core/messaging';
import { useTheme } from '@/ui/useTheme';
import { siteToMatchPattern } from '@/core/sites';
import { McpPanel } from './McpPanel';

/** 几个常用起点，每个字段都还能改。 */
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
      name: preset?.name ?? '自定义',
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
          自带密钥。任何说 OpenAI <code>chat/completions</code> 协议的服务都能用。
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-medium">模型</h2>

        {settings.providers.length === 0 && (
          <p className="text-neutral-500 dark:text-neutral-400">还没有配置模型 —— 加一个才能聊天。</p>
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
                title="使用这个模型"
              />
              <input
                className="flex-1 rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
                value={provider.name}
                onChange={(e) => patchProvider(provider.id, { name: e.target.value })}
                placeholder="名称"
              />
              <button
                className="text-xs text-red-600 hover:underline dark:text-red-400"
                onClick={() => removeProvider(provider.id)}
              >
                删除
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
            <Field label="API 密钥">
              <input
                type="password"
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={provider.apiKey}
                onChange={(e) => patchProvider(provider.id, { apiKey: e.target.value })}
                placeholder="sk-…"
              />
            </Field>
            <Field label="模型">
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
            + 自定义
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">
          语音识别 <span className="text-xs font-normal text-neutral-500">（可选）</span>
        </h2>
        <p className="text-neutral-500 dark:text-neutral-400">
          默认关闭。只有完全没有字幕的视频才需要它 —— 开启后侧栏会多出一个「语音识别」按钮。
          B 站会直接下载音频整段识别，比实时快得多；其他网站只能边播边录，视频有多长就得等多久。
          接口要兼容 OpenAI 的 <code>/audio/transcriptions</code>（Groq、OpenAI、自建 Whisper 都行）。
        </p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.asr.enabled}
            onChange={(e) => update({ asr: { ...settings.asr, enabled: e.target.checked } })}
          />
          启用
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
            <Field label="API 密钥">
              <input
                type="password"
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={settings.asr.apiKey}
                onChange={(e) => update({ asr: { ...settings.asr, apiKey: e.target.value } })}
              />
            </Field>
            <Field label="模型">
              <input
                className="w-full rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
                value={settings.asr.model}
                onChange={(e) => update({ asr: { ...settings.asr, model: e.target.value } })}
              />
            </Field>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">
          MCP 服务器 <span className="text-xs font-normal text-neutral-500">（可选）</span>
        </h2>
        <p className="text-neutral-500 dark:text-neutral-400">
          接上之后，模型除了字幕工具还能用这些服务器提供的工具。写操作默认会先弹确认，
          确认卡就出现在对话里。
        </p>
        <McpPanel
          servers={settings.mcpServers}
          onChange={(mcpServers) => update({ mcpServers })}
        />
      </section>
      <section className="space-y-3">
        <h2 className="font-medium">
          允许抓取的网站 <span className="text-xs font-normal text-neutral-500">（可选）</span>
        </h2>
        <p className="text-neutral-500 dark:text-neutral-400">
          B 站和 YouTube 一直可用。其他网站默认不碰 —— 扩展只在这里列出的站点上读取页面的字幕轨道和
          字幕请求。填域名就行，子域名自动包含。
        </p>
        <SiteList
          sites={settings.extraSites}
          onChange={(extraSites) => update({ extraSites })}
        />
      </section>

      <section className="space-y-2">
        <h2 className="font-medium">通用</h2>
        <Field label="语言">
          <select
            className="rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
            value={settings.language}
            onChange={(e) => update({ language: e.target.value as Settings['language'] })}
          >
            <option value="zh-CN">中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label="外观">
          <select
            className="rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-600"
            value={settings.theme}
            onChange={(e) => {
              const theme = e.target.value as Theme;
              // 立即生效，而不是等点保存 —— 配色要看得见才好挑。
              applyTheme(theme);
              update({ theme });
            }}
          >
            <option value="system">跟随系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select>
        </Field>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.autoFetchOnLoad}
            onChange={(e) => update({ autoFetchOnLoad: e.target.checked })}
          />
          打开侧栏时自动抓取字幕
        </label>
      </section>

      <div className="flex items-center gap-3">
        <button className="rounded bg-blue-600 px-4 py-1.5 text-white hover:bg-blue-500" onClick={() => void save()}>
          保存
        </button>
        {saved && <span className="text-xs text-green-600 dark:text-green-400">已保存</span>}
      </div>
      </div>
    </div>
  );
}

/**
 * The allowed-site list.
 *
 * Kept as free text rather than parsed on every keystroke: the pattern is only
 * built when the entry is added, and a line that cannot be parsed is rejected
 * there instead of vanishing later.
 */
function SiteList({ sites, onChange }: { sites: string[]; onChange: (next: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [rejected, setRejected] = useState(false);

  const add = () => {
    const pattern = siteToMatchPattern(draft);
    if (!pattern) {
      setRejected(true);
      return;
    }
    setRejected(false);
    setDraft('');
    if (!sites.includes(draft.trim())) onChange([...sites, draft.trim()]);
  };

  return (
    <div className="space-y-2">
      {sites.length > 0 && (
        <ul className="space-y-1">
          {sites.map((site) => (
            <li
              key={site}
              className="flex items-center gap-2 rounded border border-neutral-300 px-2 py-1 dark:border-neutral-700"
            >
              <span className="flex-1 font-mono text-xs">{site}</span>
              <span className="font-mono text-xs text-neutral-400 dark:text-neutral-500">
                {siteToMatchPattern(site)}
              </span>
              <button
                className="text-xs text-red-600 hover:underline dark:text-red-400"
                onClick={() => onChange(sites.filter((s) => s !== site))}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          className="flex-1 rounded border border-neutral-300 bg-transparent px-2 py-1 font-mono text-xs dark:border-neutral-600"
          value={draft}
          placeholder="example.com"
          onChange={(e) => {
            setDraft(e.target.value);
            setRejected(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
          onClick={add}
        >
          添加
        </button>
      </div>
      {rejected && <p className="text-xs text-red-600 dark:text-red-400">这不像一个域名。</p>}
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
