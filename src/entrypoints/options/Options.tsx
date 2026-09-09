import { useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_SETTINGS,
  send,
  type PromptPreset,
  type Provider,
  type Settings,
  type StorageUsageInfo,
  type Theme,
} from '@/core/messaging';
import { siteToMatchPattern } from '@/core/sites';
import { useTheme } from '@/ui/useTheme';
import { McpPanel } from './McpPanel';

/** 几个常用起点，每个字段都还能改。 */
const PRESETS: Array<Pick<Provider, 'name' | 'baseURL' | 'model'>> = [
  { name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
];

const inputClass =
  'w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-800';
const monoInputClass = `${inputClass} font-mono`;
const buttonClass =
  'rounded-md border border-neutral-300 px-3 py-1.5 text-xs transition hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800';
const sectionClass =
  'space-y-4 rounded-xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900';

type CleanupTarget = 'transcripts' | 'conversations' | 'knowledge' | 'all';

export function Options() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [, applyTheme] = useTheme();
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [storageStats, setStorageStats] = useState<StorageUsageInfo | null>(null);
  const [cleanupError, setCleanupError] = useState<string | null>(null);

  const refreshStats = async () => {
    try {
      setStorageStats(await send({ type: 'GET_STORAGE_USAGE' }));
    } catch {
      // The background worker can be unavailable briefly while the page opens.
    }
  };

  useEffect(() => {
    let mounted = true;
    void send({ type: 'GET_SETTINGS' }).then((next) => {
      if (mounted) setSettings(next);
    });
    void refreshStats();
    return () => {
      mounted = false;
    };
  }, []);

  const update = (patch: Partial<Settings>) => {
    setSettings((previous) => ({ ...previous, ...patch }));
    setSaved(false);
    setSaveError(null);
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await send({ type: 'SET_SETTINGS', settings });
      setSaved(true);
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const addProvider = (preset?: (typeof PRESETS)[number]) => {
    const provider: Provider = {
      id: crypto.randomUUID(),
      name: preset?.name ?? '自定义',
      baseURL: preset?.baseURL ?? '',
      apiKey: '',
      model: preset?.model ?? '',
      capabilities: { vision: false },
    };
    update({
      providers: [...settings.providers, provider],
      activeProviderId: settings.activeProviderId ?? provider.id,
    });
  };

  const patchProvider = (id: string, patch: Partial<Provider>) => {
    update({ providers: settings.providers.map((provider) => (provider.id === id ? { ...provider, ...patch } : provider)) });
  };

  const removeProvider = (id: string) => {
    const providers = settings.providers.filter((provider) => provider.id !== id);
    update({
      providers,
      activeProviderId: settings.activeProviderId === id ? (providers[0]?.id ?? null) : settings.activeProviderId,
    });
  };

  const testConnection = async (provider: Provider) => {
    setTesting((previous) => ({ ...previous, [provider.id]: true }));
    setTestResults((previous) => {
      const next = { ...previous };
      delete next[provider.id];
      return next;
    });

    try {
      const result = await send({ type: 'TEST_PROVIDER', provider });
      setTestResults((previous) => ({
        ...previous,
        [provider.id]: result.ok
          ? { ok: true, message: '连接成功！模型响应正常。' }
          : { ok: false, message: result.error || '连接失败' },
      }));
    } catch (error: unknown) {
      setTestResults((previous) => ({
        ...previous,
        [provider.id]: { ok: false, message: error instanceof Error ? error.message : String(error) },
      }));
    } finally {
      setTesting((previous) => ({ ...previous, [provider.id]: false }));
    }
  };

  const clearData = async (target: CleanupTarget) => {
    setCleanupError(null);
    const label =
      target === 'transcripts'
        ? '已缓存的字幕'
        : target === 'conversations'
          ? '所有历史会话'
          : target === 'knowledge'
            ? '个人知识库索引'
            : '全部本地数据';

    if (!window.confirm(`确定要清空${label}吗？此操作无法撤销。`)) return;

    try {
      const result = await send({ type: 'CLEAR_STORAGE_DATA', target });
      if (!result.ok) {
        setCleanupError(result.error);
        return;
      }
      await refreshStats();
    } catch (error: unknown) {
      setCleanupError(error instanceof Error ? error.message : String(error));
    }
  };

  const addPreset = () => {
    const preset: PromptPreset = {
      id: crypto.randomUUID(),
      name: '自定义指令',
      prompt: '请分析当前视频主要讲了什么。',
      scope: 'video',
      enabled: true,
      order: settings.quickPrompts.length,
    };
    update({ quickPrompts: [...settings.quickPrompts, preset] });
  };

  const patchPreset = (id: string, patch: Partial<PromptPreset>) => {
    update({ quickPrompts: settings.quickPrompts.map((preset) => (preset.id === id ? { ...preset, ...patch } : preset)) });
  };

  const removePreset = (id: string) => {
    update({ quickPrompts: settings.quickPrompts.filter((preset) => preset.id !== id) });
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-sm text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <div className="mx-auto max-w-4xl space-y-8 px-6 py-10">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 pb-5 dark:border-neutral-800">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">vSub Agent 设置控制台</h1>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              配置模型、语音识别、快捷 Prompt、MCP 工具集与本地数据管理。
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white shadow-sm transition hover:bg-blue-500 disabled:opacity-40"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存设置'}
            </button>
            {saved && <span className="text-xs font-semibold text-green-600 dark:text-green-400">已保存</span>}
          </div>
        </header>

        {saveError && (
          <p role="alert" className="-mt-4 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
            保存失败：{saveError}
          </p>
        )}

        <section className={sectionClass}>
          <div>
            <h2 className="text-base font-semibold">模型提供商 (Providers)</h2>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              支持任何兼容 OpenAI <code>/chat/completions</code> 协议的模型，可在保存前测试连接。
            </p>
          </div>

          {settings.providers.length === 0 && (
            <div className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
              还没有配置模型，请点击下方预设或添加自定义模型。
            </div>
          )}

          <div className="space-y-4">
            {settings.providers.map((provider) => {
              const isTesting = testing[provider.id] ?? false;
              const testResult = testResults[provider.id];
              const isActive = settings.activeProviderId === provider.id;

              return (
                <div
                  key={provider.id}
                  className={`space-y-3 rounded-lg border p-4 ${
                    isActive
                      ? 'border-blue-500/80 bg-blue-50/20 dark:border-blue-500/50 dark:bg-blue-950/10'
                      : 'border-neutral-200 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="active-provider"
                        checked={isActive}
                        onChange={() => update({ activeProviderId: provider.id })}
                      />
                      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
                        {isActive ? '当前激活使用' : '设为默认'}
                      </span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isTesting || !provider.baseURL || !provider.model}
                        onClick={() => void testConnection(provider)}
                        className={buttonClass}
                      >
                        {isTesting ? '正在测试…' : '测试连接'}
                      </button>
                      <button
                        type="button"
                        className="text-xs text-red-600 transition hover:underline dark:text-red-400"
                        onClick={() => removeProvider(provider.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  {testResult && (
                    <div
                      className={`rounded px-2.5 py-1.5 text-xs ${
                        testResult.ok
                          ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300'
                          : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                      }`}
                    >
                      {testResult.message}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Field label="名称">
                      <input
                        className={inputClass}
                        value={provider.name}
                        onChange={(event) => patchProvider(provider.id, { name: event.target.value })}
                        placeholder="例如：OpenAI"
                      />
                    </Field>
                    <div className="sm:col-span-2">
                      <Field label="Base URL">
                        <input
                          className={monoInputClass}
                          value={provider.baseURL}
                          onChange={(event) => patchProvider(provider.id, { baseURL: event.target.value })}
                          placeholder="https://api.openai.com/v1"
                        />
                      </Field>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="API 密钥">
                      <input
                        type="password"
                        className={monoInputClass}
                        value={provider.apiKey}
                        onChange={(event) => patchProvider(provider.id, { apiKey: event.target.value })}
                        placeholder="sk-…"
                      />
                    </Field>
                    <Field label="模型 ID">
                      <input
                        className={monoInputClass}
                        value={provider.model}
                        onChange={(event) => patchProvider(provider.id, { model: event.target.value })}
                        placeholder="gpt-4o-mini / deepseek-chat"
                      />
                    </Field>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
                    <input
                      type="checkbox"
                      checked={provider.capabilities?.vision ?? false}
                      onChange={(event) =>
                        patchProvider(provider.id, {
                          capabilities: { ...provider.capabilities, vision: event.target.checked },
                        })
                      }
                    />
                    <span>支持视觉 / 多模态截帧问答</span>
                  </label>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <span className="text-xs text-neutral-500">快速添加预设：</span>
            {PRESETS.map((preset) => (
              <button
                type="button"
                key={preset.name}
                className={buttonClass}
                onClick={() => addProvider(preset)}
              >
                + {preset.name}
              </button>
            ))}
            <button type="button" className={buttonClass} onClick={() => addProvider()}>
              + 自定义提供商
            </button>
          </div>
        </section>

        <section className={sectionClass}>
          <div>
            <h2 className="text-base font-semibold">语音识别 (ASR)</h2>
            <p className="mt-1 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
              针对完全没有自带字幕的视频。接口需兼容 OpenAI 的 <code>/audio/transcriptions</code>。
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={settings.asr.enabled}
              onChange={(event) => update({ asr: { ...settings.asr, enabled: event.target.checked } })}
            />
            <span className="font-medium">启用语音识别功能</span>
          </label>
          {settings.asr.enabled && (
            <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Field label="ASR Base URL">
                  <input
                    className={monoInputClass}
                    value={settings.asr.baseURL}
                    onChange={(event) => update({ asr: { ...settings.asr, baseURL: event.target.value } })}
                    placeholder="https://api.openai.com/v1"
                  />
                </Field>
              </div>
              <Field label="ASR API 密钥">
                <input
                  type="password"
                  className={monoInputClass}
                  value={settings.asr.apiKey}
                  onChange={(event) => update({ asr: { ...settings.asr, apiKey: event.target.value } })}
                />
              </Field>
              <Field label="ASR 模型">
                <input
                  className={monoInputClass}
                  value={settings.asr.model}
                  onChange={(event) => update({ asr: { ...settings.asr, model: event.target.value } })}
                  placeholder="whisper-large-v3 / whisper-1"
                />
              </Field>
            </div>
          )}
        </section>

        <section className={sectionClass}>
          <div>
            <h2 className="text-base font-semibold">MCP 服务器配置</h2>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              为 Agent 挂载外部工具，写操作会在执行前请求确认。
            </p>
          </div>
          <McpPanel servers={settings.mcpServers} onChange={(mcpServers) => update({ mcpServers })} />
        </section>

        <section className={sectionClass}>
          <div>
            <h2 className="text-base font-semibold">允许抓取的网站</h2>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              YouTube 与 Bilibili 默认已开启。填入其他视频站点域名即可允许网络字幕嗅探。
            </p>
          </div>
          <SiteList sites={settings.extraSites} onChange={(extraSites) => update({ extraSites })} />
        </section>

        <section className={sectionClass}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">快捷 Prompt 预设库</h2>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                在侧栏一键发送的高频分析指令。支持模板变量 <code>{'{{selection}}'}</code>。
              </p>
            </div>
            <button type="button" className={buttonClass} onClick={addPreset}>
              + 添加预设
            </button>
          </div>
          <div className="space-y-3">
            {settings.quickPrompts.map((preset) => (
              <div key={preset.id} className="space-y-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    checked={preset.enabled}
                    onChange={(event) => patchPreset(preset.id, { enabled: event.target.checked })}
                    title="在侧栏启用此快捷操作"
                  />
                  <input
                    className="w-36 rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs font-medium dark:border-neutral-700 dark:bg-neutral-800"
                    value={preset.name}
                    onChange={(event) => patchPreset(preset.id, { name: event.target.value })}
                    placeholder="按钮名称"
                  />
                  <select
                    className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-800"
                    value={preset.scope}
                    onChange={(event) => patchPreset(preset.id, { scope: event.target.value as PromptPreset['scope'] })}
                  >
                    <option value="video">针对当前视频</option>
                    <option value="selection">针对划选文本</option>
                    <option value="global">通用话题</option>
                  </select>
                  <button
                    type="button"
                    className="ml-auto text-xs text-red-600 transition hover:underline dark:text-red-400"
                    onClick={() => removePreset(preset.id)}
                  >
                    删除
                  </button>
                </div>
                <textarea
                  rows={2}
                  className={`${inputClass} leading-relaxed`}
                  value={preset.prompt}
                  onChange={(event) => patchPreset(preset.id, { prompt: event.target.value })}
                  placeholder="指令内容..."
                />
              </div>
            ))}
          </div>
        </section>

        <section className={sectionClass}>
          <h2 className="text-base font-semibold">会话、字幕与导出设置</h2>
          <div className="space-y-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={settings.chat.saveHistory}
                onChange={(event) => update({ chat: { ...settings.chat, saveHistory: event.target.checked } })}
              />
              开启会话持久化（自动保存对话记录到本地）
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={settings.chat.autoTitle}
                onChange={(event) => update({ chat: { ...settings.chat, autoTitle: event.target.checked } })}
              />
              自动根据首次提问生成简短会话标题
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={settings.autoFetchOnLoad}
                onChange={(event) => update({ autoFetchOnLoad: event.target.checked })}
              />
              打开侧栏时自动抓取当前视频字幕
            </label>

            <div className="grid grid-cols-1 gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs sm:col-span-2">
                <input
                  type="checkbox"
                  checked={settings.subtitle.bilingual}
                  onChange={(event) => update({ subtitle: { ...settings.subtitle, bilingual: event.target.checked } })}
                />
                显示双语字幕
              </label>
              <Field label="字幕翻译目标语言">
                <select
                  className={inputClass}
                  value={settings.subtitle.targetLang}
                  onChange={(event) => update({ subtitle: { ...settings.subtitle, targetLang: event.target.value } })}
                >
                  <option value="zh-CN">中文</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                  <option value="ko">한국어</option>
                </select>
              </Field>
              <Field label="字幕字号">
                <select
                  className={inputClass}
                  value={settings.subtitle.fontSize}
                  onChange={(event) =>
                    update({ subtitle: { ...settings.subtitle, fontSize: event.target.value as Settings['subtitle']['fontSize'] } })
                  }
                >
                  <option value="sm">小</option>
                  <option value="base">中</option>
                  <option value="lg">大</option>
                </select>
              </Field>
              <Field label="默认导出格式">
                <select
                  className={inputClass}
                  value={settings.export.defaultFormat}
                  onChange={(event) =>
                    update({ export: { ...settings.export, defaultFormat: event.target.value as Settings['export']['defaultFormat'] } })
                  }
                >
                  <option value="markdown">Markdown 笔记 (.md)</option>
                  <option value="srt">SRT 字幕文件 (.srt)</option>
                  <option value="vtt">WebVTT 字幕文件 (.vtt)</option>
                  <option value="txt">纯文本 (.txt)</option>
                  <option value="json">JSON 结构数据 (.json)</option>
                </select>
              </Field>
              <label className="flex cursor-pointer items-center gap-2 self-end pb-1 text-xs">
                <input
                  type="checkbox"
                  checked={settings.export.includeTimestamps}
                  onChange={(event) => update({ export: { ...settings.export, includeTimestamps: event.target.checked } })}
                />
                导出时包含时间戳
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs sm:col-span-2">
                <input
                  type="checkbox"
                  checked={settings.knowledgeBase.autoIndex}
                  onChange={(event) => update({ knowledgeBase: { ...settings.knowledgeBase, autoIndex: event.target.checked } })}
                />
                获取字幕后自动建立个人知识库索引
              </label>
            </div>
          </div>
        </section>

        <section className={sectionClass}>
          <h2 className="text-base font-semibold">通用设置</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="语言">
              <select
                className={inputClass}
                value={settings.language}
                onChange={(event) => update({ language: event.target.value as Settings['language'] })}
              >
                <option value="zh-CN">中文</option>
                <option value="en">English</option>
              </select>
            </Field>
            <Field label="界面主题">
              <select
                className={inputClass}
                value={settings.theme}
                onChange={(event) => {
                  const theme = event.target.value as Theme;
                  applyTheme(theme);
                  update({ theme });
                }}
              >
                <option value="system">跟随浏览器/操作系统</option>
                <option value="light">浅色模式</option>
                <option value="dark">深色模式</option>
              </select>
            </Field>
          </div>
        </section>

        <section className={sectionClass}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">本地数据与存储管理</h2>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">查看本地数据占用情况，支持安全清理。</p>
            </div>
            <button type="button" className="text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => void refreshStats()}>
              刷新统计
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="已存视频字幕" value={storageStats?.transcriptsCount ?? 0} />
            <Stat label="历史问答会话" value={storageStats?.conversationsCount ?? 0} />
            <Stat label="对话消息总数" value={storageStats?.messagesCount ?? 0} />
            <Stat
              label="知识库视频数"
              value={`${storageStats?.knowledgeDocumentsCount ?? 0} (${storageStats?.knowledgeChunksCount ?? 0} 片)`}
            />
          </div>
          <div className="text-xs text-neutral-500">
            预估存储占用：{Math.round((storageStats?.estimatedBytes ?? 0) / 1024)} KB
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <button type="button" className={buttonClass} onClick={() => void clearData('transcripts')}>
              清空字幕缓存
            </button>
            <button type="button" className={buttonClass} onClick={() => void clearData('conversations')}>
              清空历史会话
            </button>
            <button type="button" className={buttonClass} onClick={() => void clearData('knowledge')}>
              清空个人知识库
            </button>
            <button
              type="button"
              className="rounded-md border border-red-300 bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
              onClick={() => void clearData('all')}
            >
              清空全部本地数据
            </button>
          </div>
          {cleanupError && (
            <div role="alert" className="rounded bg-red-50 px-2.5 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
              清理失败：{cleanupError}
            </div>
          )}
        </section>

        <div className="flex items-center gap-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
          <button
            type="button"
            className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white shadow-sm transition hover:bg-blue-500 disabled:opacity-40"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? '保存中…' : '保存设置'}
          </button>
          {saved && <span className="text-xs font-semibold text-green-600 dark:text-green-400">已保存</span>}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-center dark:border-neutral-800 dark:bg-neutral-800/50">
      <div className="text-lg font-semibold">{value}</div>
      <div className="text-[11px] text-neutral-500">{label}</div>
    </div>
  );
}

/** The allowed-site list. Invalid entries are rejected when they are added. */
function SiteList({ sites, onChange }: { sites: string[]; onChange: (next: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [rejected, setRejected] = useState(false);

  const add = () => {
    const value = draft.trim();
    if (!siteToMatchPattern(value)) {
      setRejected(true);
      return;
    }
    setRejected(false);
    setDraft('');
    if (!sites.includes(value)) onChange([...sites, value]);
  };

  return (
    <div className="space-y-2">
      {sites.length > 0 && (
        <ul className="space-y-1.5">
          {sites.map((site) => (
            <li
              key={site}
              className="flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-1.5 dark:border-neutral-800 dark:bg-neutral-800/50"
            >
              <span className="flex-1 font-mono text-xs font-medium">{site}</span>
              <span className="font-mono text-xs text-neutral-400 dark:text-neutral-500">{siteToMatchPattern(site)}</span>
              <button
                type="button"
                className="text-xs text-red-600 transition hover:underline dark:text-red-400"
                onClick={() => onChange(sites.filter((entry) => entry !== site))}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          className={`${monoInputClass} flex-1`}
          value={draft}
          placeholder="例如：coursera.org"
          onChange={(event) => {
            setDraft(event.target.value);
            setRejected(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className={buttonClass} onClick={add}>
          添加站点
        </button>
      </div>
      {rejected && <p className="text-xs text-red-600 dark:text-red-400">这不像一个合法的主机名或域名。</p>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
    </label>
  );
}
