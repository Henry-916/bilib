import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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
import { KnowledgeRetrievalPanel } from './KnowledgeRetrievalPanel';
import { buttonClass, inputClass, monoInputClass, panelCardClass, primaryButtonClass } from './styles';
import {
  AppearanceIcon,
  KnowledgeSearchIcon,
  McpIcon,
  MicIcon,
  PromptsIcon,
  ProviderIcon,
  SessionsIcon,
  SitesIcon,
  StorageIcon,
  SubtitleIcon,
} from './categoryIcons';

export type CategoryId =
  | 'providers'
  | 'asr'
  | 'mcp'
  | 'sites'
  | 'subtitle'
  | 'knowledge'
  | 'prompts'
  | 'sessions'
  | 'appearance'
  | 'storage';

export interface CategoryDef {
  id: CategoryId;
  label: string;
  icon: (props: { className?: string }) => ReactNode;
}

export interface CategoryGroupDef {
  id: string;
  label: string;
  testId: string;
  categories: CategoryDef[];
}

export const CATEGORY_GROUPS: CategoryGroupDef[] = [
  {
    id: 'model',
    label: '模型与能力',
    testId: 'options-category-group-model',
    categories: [
      { id: 'providers', label: '模型提供商', icon: ProviderIcon },
      { id: 'asr', label: '语音识别', icon: MicIcon },
      { id: 'mcp', label: 'MCP 工具', icon: McpIcon },
    ],
  },
  {
    id: 'translation',
    label: '字幕与知识',
    testId: 'options-category-group-translation',
    categories: [
      { id: 'sites', label: '允许的网站', icon: SitesIcon },
      { id: 'subtitle', label: '字幕与翻译', icon: SubtitleIcon },
      { id: 'knowledge', label: '知识库检索', icon: KnowledgeSearchIcon },
    ],
  },
  {
    id: 'app',
    label: '应用',
    testId: 'options-category-group-app',
    categories: [
      { id: 'prompts', label: '快捷提示词', icon: PromptsIcon },
      { id: 'sessions', label: '会话与导出', icon: SessionsIcon },
      { id: 'appearance', label: '外观', icon: AppearanceIcon },
      { id: 'storage', label: '本地数据', icon: StorageIcon },
    ],
  },
];

export const CATEGORIES: CategoryDef[] = CATEGORY_GROUPS.flatMap((group) => group.categories);

/** 几个常用起点，每个字段都还能改。 */
const PRESETS: Array<Pick<Provider, 'name' | 'baseURL' | 'model'>> = [
  { name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
];

type CleanupTarget = 'transcripts' | 'conversations' | 'knowledge' | 'all';

export function Options() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [activeCategory, setActiveCategory] = useState<CategoryId>('providers');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Bumped after each successful save so status views re-read saved settings. */
  const [saveCount, setSaveCount] = useState(0);
  const [, applyTheme] = useTheme();
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [storageStats, setStorageStats] = useState<StorageUsageInfo | null>(null);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [cleanupMessage, setCleanupMessage] = useState<string | null>(null);
  const categoryButtonRefs = useRef<Partial<Record<CategoryId, HTMLButtonElement | null>>>({});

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

  const handleCategoryKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? CATEGORIES.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + CATEGORIES.length) % CATEGORIES.length;
    const nextCategory = CATEGORIES[nextIndex];
    if (!nextCategory) return;
    setActiveCategory(nextCategory.id);
    categoryButtonRefs.current[nextCategory.id]?.focus();
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await send({ type: 'SET_SETTINGS', settings });
      setSaved(true);
      setSaveCount((count) => count + 1);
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
    setTestResults((previous) => {
      if (!previous[id]) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    update({
      providers: settings.providers.map((provider) =>
        provider.id === id ? { ...provider, ...patch } : provider,
      ),
    });
  };

  const removeProvider = (id: string) => {
    const providers = settings.providers.filter((provider) => provider.id !== id);
    update({
      providers,
      activeProviderId:
        settings.activeProviderId === id ? (providers[0]?.id ?? null) : settings.activeProviderId,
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
        [provider.id]: {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        },
      }));
    } finally {
      setTesting((previous) => ({ ...previous, [provider.id]: false }));
    }
  };

  const clearData = async (target: CleanupTarget) => {
    setCleanupError(null);
    setCleanupMessage(null);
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
      setCleanupMessage(`已清理${label}。`);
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
    update({
      quickPrompts: settings.quickPrompts.map((preset) =>
        preset.id === id ? { ...preset, ...patch } : preset,
      ),
    });
  };

  const removePreset = (id: string) => {
    update({ quickPrompts: settings.quickPrompts.filter((preset) => preset.id !== id) });
  };

  return (
    <div className="flex min-h-screen flex-col bg-neutral-50 text-sm text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      {/* 顶部固定页面标题、保存设置及保存状态 */}
      <header className="sticky top-0 z-20 border-b border-neutral-200 bg-white/95 backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-xs font-bold text-white shadow-sm">
              vS
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-neutral-900 dark:text-white sm:text-lg">
                vSub Agent 设置控制台
              </h1>
              <p className="hidden text-xs text-neutral-500 dark:text-neutral-400 sm:block">
                配置模型、语音识别、MCP 工具、快捷指令及本地数据管理
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {saved && (
              <span
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="flex items-center gap-1 text-xs font-semibold text-green-600 dark:text-green-400"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                  <path
                    fillRule="evenodd"
                    d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                    clipRule="evenodd"
                  />
                </svg>
                已保存
              </span>
            )}
            {saveError && (
              <span role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
                保存失败：{saveError}
              </span>
            )}
            <button
              type="button"
              className={primaryButtonClass}
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </div>
      </header>

      {/* 控制台主体布局：最大宽度约 1280px，导航 220px，右侧配置区自适应 */}
      <div className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 py-6 sm:px-6 md:flex-row md:items-start md:gap-8">
        {/* 窗口窄于 768px 时导航改为顶部分类选择 */}
        <div className="w-full md:hidden">
          <label
            htmlFor="category-select"
            className="mb-1.5 block text-xs font-medium text-neutral-500 dark:text-neutral-400"
          >
            设置分类
          </label>
          <select
            id="category-select"
            name="category-select"
            aria-label="设置分类"
            value={activeCategory}
            onChange={(event) => {
              const value = event.target.value;
              setActiveCategory((value === 'general' ? 'appearance' : value) as CategoryId);
            }}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-sm focus:border-blue-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          >
            {CATEGORY_GROUPS.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {/* 左侧 220px 分类导航 */}
        <nav
          className="hidden w-[220px] shrink-0 space-y-3 rounded-xl border border-neutral-200 bg-white p-2 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:block"
          aria-label="设置分类导航"
          role="tablist"
          aria-orientation="vertical"
        >
          {CATEGORY_GROUPS.map((group, groupIndex) => (
            <div key={group.id} className="space-y-1">
              <div
                data-testid={group.testId}
                className={`px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 ${
                  groupIndex > 0 ? 'pt-2' : ''
                }`}
              >
                {group.label}
              </div>
              {group.categories.map((category) => {
                const isActive = activeCategory === category.id;
                const Icon = category.icon;
                const categoryIndex = CATEGORIES.findIndex((c) => c.id === category.id);
                return (
                  <button
                    key={category.id}
                    id={`tab-${category.id}`}
                    data-testid={`tab-${category.id}`}
                    {...(category.id === 'appearance' ? { 'data-alias': 'tab-general' } : {})}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls={`panel-${category.id}`}
                    tabIndex={isActive ? 0 : -1}
                    ref={(element) => {
                      categoryButtonRefs.current[category.id] = element;
                    }}
                    onClick={() => setActiveCategory(category.id)}
                    onKeyDown={(event) => handleCategoryKeyDown(event, categoryIndex)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                      isActive
                        ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                        : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400 dark:text-neutral-500'
                      }`}
                    />
                    <span className="truncate">{category.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* 右侧配置区：所有分类保持挂载，切换时不卸载任何表单与状态 */}
        <main className="min-w-0 flex-1">
          {/* 1. 模型提供商 */}
          <section
            role="tabpanel"
            id="panel-providers"
            data-testid="panel-providers"
            aria-labelledby="tab-providers"
            hidden={activeCategory !== 'providers'}
            className={activeCategory === 'providers' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="模型提供商"
              description="支持任何兼容 OpenAI /chat/completions 协议的模型，可在保存前测试连接。"
            />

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
                    className={`space-y-4 rounded-lg border p-4 transition ${
                      isActive
                        ? 'border-blue-500/80 bg-blue-50/20 dark:border-blue-500/50 dark:bg-blue-950/10'
                        : 'border-neutral-200 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200/70 pb-3 dark:border-neutral-800">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="radio"
                          id={`provider-active-${provider.id}`}
                          name="active-provider"
                          checked={isActive}
                          onChange={() => update({ activeProviderId: provider.id })}
                        />
                        <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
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
                        role={testResult.ok ? 'status' : 'alert'}
                        aria-live={testResult.ok ? 'polite' : 'assertive'}
                        aria-atomic="true"
                        className={`rounded-lg px-3 py-2 text-xs ${
                          testResult.ok
                            ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300'
                            : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                        }`}
                      >
                        {testResult.message}
                      </div>
                    )}

                    {/* 宽屏响应式排版：相关字段并排 */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field label="名称">
                        <input
                          id={`provider-name-${provider.id}`}
                          name={`provider-name-${provider.id}`}
                          className={inputClass}
                          value={provider.name}
                          onChange={(event) => patchProvider(provider.id, { name: event.target.value })}
                          placeholder="例如：OpenAI"
                        />
                      </Field>
                      <Field label="模型 ID">
                        <input
                          id={`provider-model-${provider.id}`}
                          name={`provider-model-${provider.id}`}
                          className={monoInputClass}
                          value={provider.model}
                          onChange={(event) => patchProvider(provider.id, { model: event.target.value })}
                          placeholder="gpt-4o-mini / deepseek-chat"
                        />
                      </Field>
                    </div>

                    {/* 长 URL 整行 */}
                    <Field label="Base URL">
                      <input
                        id={`provider-base-url-${provider.id}`}
                        name={`provider-base-url-${provider.id}`}
                        className={monoInputClass}
                        value={provider.baseURL}
                        onChange={(event) => patchProvider(provider.id, { baseURL: event.target.value })}
                        placeholder="https://api.openai.com/v1"
                      />
                    </Field>

                    {/* 长密钥整行 */}
                    <Field label="API 密钥">
                      <input
                        type="password"
                        id={`provider-api-key-${provider.id}`}
                        name={`provider-api-key-${provider.id}`}
                        className={monoInputClass}
                        value={provider.apiKey}
                        onChange={(event) => patchProvider(provider.id, { apiKey: event.target.value })}
                        placeholder="sk-…"
                      />
                    </Field>

                    <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
                      <input
                        type="checkbox"
                        id={`provider-vision-${provider.id}`}
                        name={`provider-vision-${provider.id}`}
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

            <div className="flex flex-wrap items-center gap-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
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

          {/* 2. 语音识别 */}
          <section
            role="tabpanel"
            id="panel-asr"
            data-testid="panel-asr"
            aria-labelledby="tab-asr"
            hidden={activeCategory !== 'asr'}
            className={activeCategory === 'asr' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="语音识别"
              description="针对完全没有自带字幕的视频。接入阿里云百炼（Model Studio）Qwen Audio 语音识别服务，扩展将自动请求固定的 /api/v1/services/aigc/multimodal-generation/generation 端点。"
            />

            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                id="asr-enabled"
                name="asr-enabled"
                checked={settings.asr.enabled}
                onChange={(event) => update({ asr: { ...settings.asr, enabled: event.target.checked } })}
              />
              <span className="font-medium">启用语音识别功能</span>
            </label>

            {settings.asr.enabled && (
              <div className="space-y-4 pt-2">
                {/* 长 URL 整行 */}
                <Field
                  label="ASR Base URL"
                  hint="请输入阿里云百炼工作空间根地址（例如 https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com）。扩展会自动请求固定的 Qwen Audio 端点 /api/v1/services/aigc/multimodal-generation/generation，请勿输入任何 /audio/transcriptions 路径或接口后缀。"
                >
                  <input
                    id="asr-base-url"
                    name="asr-base-url"
                    className={monoInputClass}
                    value={settings.asr.baseURL}
                    onChange={(event) => update({ asr: { ...settings.asr, baseURL: event.target.value } })}
                    placeholder="https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com"
                  />
                </Field>

                {/* 长密钥整行 */}
                <Field label="ASR API 密钥">
                  <input
                    type="password"
                    id="asr-api-key"
                    name="asr-api-key"
                    className={monoInputClass}
                    value={settings.asr.apiKey}
                    onChange={(event) => update({ asr: { ...settings.asr, apiKey: event.target.value } })}
                    placeholder="sk-…"
                  />
                </Field>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field
                    label="ASR 模型"
                    hint="默认推荐使用 qwen-audio-3.0-asr-flash 模型。"
                  >
                    <input
                      id="asr-model"
                      name="asr-model"
                      className={monoInputClass}
                      value={settings.asr.model}
                      onChange={(event) => update({ asr: { ...settings.asr, model: event.target.value } })}
                      placeholder="qwen-audio-3.0-asr-flash"
                    />
                  </Field>

                  <Field
                    label="识别语言"
                    hint="「自动检测」不向接口发送语言提示，由模型自主判断语种；选择「中文」或「English」将作为识别提示发送。"
                  >
                    <select
                      id="asr-language"
                      name="asr-language"
                      className={inputClass}
                      value={settings.asr.language ?? 'auto'}
                      onChange={(event) =>
                        update({
                          asr: {
                            ...settings.asr,
                            language: event.target.value as Settings['asr']['language'],
                          },
                        })
                      }
                    >
                      <option value="auto">自动检测（推荐）</option>
                      <option value="zh">中文</option>
                      <option value="en">English</option>
                    </select>
                  </Field>
                </div>
              </div>
            )}
          </section>

          {/* 3. MCP 工具 */}
          <section
            role="tabpanel"
            id="panel-mcp"
            data-testid="panel-mcp"
            aria-labelledby="tab-mcp"
            hidden={activeCategory !== 'mcp'}
            className={activeCategory === 'mcp' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="MCP 工具"
              description="为 Agent 挂载外部工具，写操作会在执行前请求确认。"
            />
            <McpPanel servers={settings.mcpServers} onChange={(mcpServers) => update({ mcpServers })} />
          </section>

          {/* 4. 允许的网站 */}
          <section
            role="tabpanel"
            id="panel-sites"
            data-testid="panel-sites"
            aria-labelledby="tab-sites"
            hidden={activeCategory !== 'sites'}
            className={activeCategory === 'sites' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="允许的网站"
              description="YouTube 与 Bilibili 默认已开启。填入其他视频站点域名即可允许网络字幕嗅探。"
            />
            <SiteList sites={settings.extraSites} onChange={(extraSites) => update({ extraSites })} />
          </section>

          {/* 5. 字幕与翻译 */}
          <section
            role="tabpanel"
            id="panel-subtitle"
            data-testid="panel-subtitle"
            aria-labelledby="tab-subtitle"
            hidden={activeCategory !== 'subtitle'}
            className={activeCategory === 'subtitle' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="字幕与翻译"
              description="配置首选字幕语言、自动抓取行为、双语对照展示与翻译目标语言及排版字号。"
            />

            {/* 字幕抓取与显示 */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                字幕抓取与显示
              </h3>
              <div className="space-y-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    id="auto-fetch-on-load"
                    name="auto-fetch-on-load"
                    checked={settings.autoFetchOnLoad}
                    onChange={(event) => update({ autoFetchOnLoad: event.target.checked })}
                  />
                  <span>打开侧栏时自动抓取当前视频字幕</span>
                </label>
                <div className="space-y-1">
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      id="subtitle-bilingual"
                      name="subtitle-bilingual"
                      checked={settings.subtitle.bilingual}
                      onChange={(event) =>
                        update({ subtitle: { ...settings.subtitle, bilingual: event.target.checked } })
                      }
                    />
                    <span className="font-medium">默认双语字幕</span>
                  </label>
                  <p className="pl-5 text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">
                    有有效译文时默认以双语对照展示；在面板中手动切换后，当前视频与语言内保留选择；无译文时显示原文，不自动发起付费翻译。
                  </p>
                </div>
              </div>
            </div>

            {/* 语言与排版 */}
            <div className="space-y-3 border-t border-neutral-200 pt-5 dark:border-neutral-800">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                语言与排版
              </h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field
                  label="首选字幕语言"
                  hint="视频提供多条字幕轨时优先抓取哪一条；没有匹配的就用第一条。界面始终是中文。"
                >
                  <select
                    id="preferred-language"
                    name="preferred-language"
                    className={inputClass}
                    value={settings.language}
                    onChange={(event) => update({ language: event.target.value as Settings['language'] })}
                  >
                    <option value="zh-CN">中文</option>
                    <option value="en">English</option>
                  </select>
                </Field>
                <Field
                  label="字幕翻译目标语言"
                  hint="驱动 AI 翻译请求与译文缓存匹配，同时作为导出时的目标语言标注。"
                >
                  <select
                    id="subtitle-target-lang"
                    name="subtitle-target-lang"
                    className={inputClass}
                    value={settings.subtitle.targetLang}
                    onChange={(event) =>
                      update({ subtitle: { ...settings.subtitle, targetLang: event.target.value } })
                    }
                  >
                    <option value="zh-CN">中文 (zh-CN)</option>
                    <option value="en">English (en)</option>
                    <option value="ja">日本語 (ja)</option>
                    <option value="ko">한국어 (ko)</option>
                  </select>
                </Field>
                <Field
                  label="字幕字号"
                  hint="实时改变侧栏字幕正文及译文字号（小 / 中 / 大），保持排版可读。"
                >
                  <select
                    id="subtitle-font-size"
                    name="subtitle-font-size"
                    className={inputClass}
                    value={settings.subtitle.fontSize}
                    onChange={(event) =>
                      update({
                        subtitle: {
                          ...settings.subtitle,
                          fontSize: event.target.value as Settings['subtitle']['fontSize'],
                        },
                      })
                    }
                  >
                    <option value="sm">小 (sm)</option>
                    <option value="base">中 (base)</option>
                    <option value="lg">大 (lg)</option>
                  </select>
                </Field>
              </div>
            </div>
          </section>

          {/* 6. 知识库检索 */}
          <section
            role="tabpanel"
            id="panel-knowledge"
            data-testid="panel-knowledge"
            aria-labelledby="tab-knowledge"
            hidden={activeCategory !== 'knowledge'}
            className={activeCategory === 'knowledge' ? panelCardClass : 'hidden'}
          >
            <KnowledgeRetrievalPanel
              key={saveCount}
              knowledgeBase={settings.knowledgeBase}
              active={activeCategory === 'knowledge'}
              onChange={(knowledgeBase) => update({ knowledgeBase })}
            />
          </section>

          {/* 7. 快捷提示词 */}
          <section
            role="tabpanel"
            id="panel-prompts"
            data-testid="panel-prompts"
            aria-labelledby="tab-prompts"
            hidden={activeCategory !== 'prompts'}
            className={activeCategory === 'prompts' ? panelCardClass : 'hidden'}
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 pb-4 dark:border-neutral-800">
              <div>
                <h2 className="text-base font-semibold tracking-tight text-neutral-900 dark:text-white">
                  快捷提示词
                </h2>
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  在侧栏一键发送的高频分析指令。支持模板变量 <code>{'{{selection}}'}</code>。
                </p>
              </div>
              <button type="button" className={buttonClass} onClick={addPreset}>
                + 添加预设
              </button>
            </div>

            <div className="space-y-4">
              {settings.quickPrompts.map((preset) => (
                <div
                  key={preset.id}
                  className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-900/50"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                      <input
                        type="checkbox"
                        id={`quick-prompt-enabled-${preset.id}`}
                        name={`quick-prompt-enabled-${preset.id}`}
                        checked={preset.enabled}
                        onChange={(event) => patchPreset(preset.id, { enabled: event.target.checked })}
                        title="在侧栏启用此快捷操作"
                      />
                      <span>启用</span>
                    </label>
                    <input
                      id={`quick-prompt-name-${preset.id}`}
                      name={`quick-prompt-name-${preset.id}`}
                      className="min-w-0 flex-1 basis-40 rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-xs font-medium dark:border-neutral-700 dark:bg-neutral-800"
                      aria-label="快捷提示词名称"
                      value={preset.name}
                      onChange={(event) => patchPreset(preset.id, { name: event.target.value })}
                      placeholder="按钮名称"
                    />
                    <select
                      id={`quick-prompt-scope-${preset.id}`}
                      name={`quick-prompt-scope-${preset.id}`}
                      className="min-w-0 max-w-full flex-1 rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-800 sm:flex-none"
                      aria-label="快捷提示词范围"
                      value={preset.scope}
                      onChange={(event) =>
                        patchPreset(preset.id, { scope: event.target.value as PromptPreset['scope'] })
                      }
                    >
                      <option value="video">针对当前视频</option>
                      <option value="selection">针对划选文本</option>
                      <option value="global">通用话题</option>
                    </select>
                    <button
                      type="button"
                      className="shrink-0 text-xs text-red-600 transition hover:underline dark:text-red-400 sm:ml-auto"
                      onClick={() => removePreset(preset.id)}
                    >
                      删除
                    </button>
                  </div>

                  {/* 提示词整行 */}
                  <Field label="指令内容">
                    <textarea
                      id={`quick-prompt-content-${preset.id}`}
                      name={`quick-prompt-content-${preset.id}`}
                      rows={3}
                      className={`${inputClass} leading-relaxed font-mono text-xs`}
                      value={preset.prompt}
                      onChange={(event) => patchPreset(preset.id, { prompt: event.target.value })}
                      placeholder="指令内容..."
                    />
                  </Field>
                </div>
              ))}
            </div>
          </section>

          {/* 8. 会话与导出 */}
          <section
            role="tabpanel"
            id="panel-sessions"
            data-testid="panel-sessions"
            aria-labelledby="tab-sessions"
            hidden={activeCategory !== 'sessions'}
            className={activeCategory === 'sessions' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="会话与导出"
              description="管理会话持久化与标题生成，以及导出默认格式与时间戳设置。"
            />

            {/* 会话配置 */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                会话设置
              </h3>
              <div className="space-y-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    id="chat-save-history"
                    name="chat-save-history"
                    checked={settings.chat.saveHistory}
                    onChange={(event) =>
                      update({ chat: { ...settings.chat, saveHistory: event.target.checked } })
                    }
                  />
                  <span>开启会话持久化（自动保存对话记录到本地）</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    id="chat-auto-title"
                    name="chat-auto-title"
                    checked={settings.chat.autoTitle}
                    onChange={(event) =>
                      update({ chat: { ...settings.chat, autoTitle: event.target.checked } })
                    }
                  />
                  <span>自动根据首次提问生成简短会话标题</span>
                </label>
              </div>
            </div>

            {/* 导出配置 */}
            <div className="space-y-3 border-t border-neutral-200 pt-5 dark:border-neutral-800">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                导出设置
              </h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  label="默认导出格式"
                  hint="导出入口提供明确的默认格式快捷操作，同时保留其他格式选择。"
                >
                  <select
                    id="export-default-format"
                    name="export-default-format"
                    className={inputClass}
                    value={settings.export.defaultFormat}
                    onChange={(event) =>
                      update({
                        export: {
                          ...settings.export,
                          defaultFormat: event.target.value as Settings['export']['defaultFormat'],
                        },
                      })
                    }
                  >
                    <option value="markdown">Markdown 笔记 (.md)</option>
                    <option value="srt">SRT 字幕文件 (.srt)</option>
                    <option value="vtt">WebVTT 字幕文件 (.vtt)</option>
                    <option value="txt">纯文本 (.txt)</option>
                    <option value="json">JSON 结构数据 (.json)</option>
                  </select>
                </Field>
                <div className="space-y-1 pt-1 sm:pt-0">
                  <Field
                    label="时间戳设置"
                    hint="应用于字幕 TXT、Markdown 及双语版本；SRT/VTT 必须保留时轴，JSON 保留结构化时间字段。"
                  >
                    <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs">
                      <input
                        type="checkbox"
                        id="export-include-timestamps"
                        name="export-include-timestamps"
                        checked={settings.export.includeTimestamps}
                        onChange={(event) =>
                          update({ export: { ...settings.export, includeTimestamps: event.target.checked } })
                        }
                      />
                      <span>导出时包含时间戳</span>
                    </label>
                  </Field>
                </div>
              </div>
            </div>
          </section>

          {/* 9. 外观 */}
          <section
            role="tabpanel"
            id="panel-appearance"
            data-testid="panel-appearance"
            data-alias="panel-general"
            aria-labelledby="tab-appearance"
            hidden={activeCategory !== 'appearance'}
            className={activeCategory === 'appearance' ? panelCardClass : 'hidden'}
          >
            <PanelHeader
              title="外观"
              description="配置界面明暗主题显示模式。"
            />
            <div className="max-w-xs">
              <Field label="界面主题" hint="设置插件界面明暗主题显示风格。">
                <select
                  id="appearance-theme"
                  name="appearance-theme"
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

          {/* 10. 本地数据 */}
          <section
            role="tabpanel"
            id="panel-storage"
            data-testid="panel-storage"
            aria-labelledby="tab-storage"
            hidden={activeCategory !== 'storage'}
            className={activeCategory === 'storage' ? panelCardClass : 'hidden'}
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 pb-4 dark:border-neutral-800">
              <div>
                <h2 className="text-base font-semibold tracking-tight text-neutral-900 dark:text-white">
                  本地数据
                </h2>
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  查看本地数据占用情况，支持安全清理。
                </p>
              </div>
              <button
                type="button"
                className="text-xs font-medium text-blue-600 transition hover:underline dark:text-blue-400"
                onClick={() => void refreshStats()}
              >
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

            <div className="text-xs text-neutral-500 dark:text-neutral-400">
              预估存储占用：{Math.round((storageStats?.estimatedBytes ?? 0) / 1024)} KB
            </div>

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                className={buttonClass}
                onClick={() => void clearData('transcripts')}
              >
                清空字幕缓存
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => void clearData('conversations')}
              >
                清空历史会话
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => void clearData('knowledge')}
              >
                清空个人知识库
              </button>
              <button
                type="button"
                className="rounded-md border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 transition hover:bg-red-100 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-900/60"
                onClick={() => void clearData('all')}
              >
                清空全部本地数据
              </button>
            </div>

            {cleanupError && (
              <div
                role="alert"
                className="rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
              >
                清理失败：{cleanupError}
              </div>
            )}
            {cleanupMessage && (
              <div role="status" aria-live="polite" className="text-xs text-green-600 dark:text-green-400">
                {cleanupMessage}
              </div>
            )}
          </section>

          {/* 底部保存按钮，方便长页面快速保存 */}
          <div className="flex items-center justify-between border-t border-neutral-200/80 pt-6 dark:border-neutral-800">
            <div className="flex items-center gap-2">
              {saved && (
                <span
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="text-xs font-semibold text-green-600 dark:text-green-400"
                >
                  已保存全部设置
                </span>
              )}
              {saveError && (
                <span role="alert" className="text-xs text-red-600 dark:text-red-400">
                  保存失败：{saveError}
                </span>
              )}
            </div>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </main>
      </div>
    </div>
  );
}

function PanelHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="border-b border-neutral-200 pb-4 dark:border-neutral-800">
      <h2 className="text-base font-semibold tracking-tight text-neutral-900 dark:text-white">
        {title}
      </h2>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{description}</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-center dark:border-neutral-800 dark:bg-neutral-800/50">
      <div className="text-lg font-semibold tracking-tight">{value}</div>
      <div className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">{label}</div>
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
    <div className="space-y-3">
      {sites.length > 0 && (
        <ul className="space-y-1.5">
          {sites.map((site) => (
            <li
              key={site}
              className="flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-1.5 dark:border-neutral-800 dark:bg-neutral-800/50"
            >
              <span className="flex-1 font-mono text-xs font-medium">{site}</span>
              <span className="font-mono text-xs text-neutral-400 dark:text-neutral-500">
                {siteToMatchPattern(site)}
              </span>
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
          id="site-list-add-input"
          name="site-list-add-input"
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

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  /** One line under the control, for settings whose effect is not obvious. */
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && (
        <span className="mt-1 block text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">
          {hint}
        </span>
      )}
    </label>
  );
}
