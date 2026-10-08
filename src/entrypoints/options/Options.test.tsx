import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings, StorageUsageInfo } from "@/core/messaging";
import { CATEGORIES, CATEGORY_GROUPS, Options } from "./Options";

const initialSettings: Settings = {
  providers: [
    {
      id: "prov-1",
      name: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      capabilities: { vision: false },
    },
  ],
  activeProviderId: "prov-1",
  asr: {
    enabled: false,
    baseURL: "https://workspace-test.cn-beijing.maas.aliyuncs.com",
    apiKey: "",
    model: "qwen-audio-3.0-asr-flash",
    language: "auto",
  },
  language: "zh-CN",
  autoFetchOnLoad: false,
  theme: "system",
  mcpServers: [],
  extraSites: ["example.com"],
  chat: { saveHistory: true, autoTitle: true },
  subtitle: { bilingual: false, targetLang: "zh-CN", fontSize: "sm" },
  export: { defaultFormat: "markdown", includeTimestamps: true },
  knowledgeBase: { autoIndex: false },
  quickPrompts: [
    {
      id: "prompt-1",
      name: "分析要点",
      prompt: "请分析视频要点",
      scope: "video",
      enabled: true,
      order: 0,
    },
  ],
};

const initialStats: StorageUsageInfo = {
  transcriptsCount: 3,
  conversationsCount: 5,
  messagesCount: 20,
  knowledgeDocumentsCount: 2,
  knowledgeChunksCount: 8,
  estimatedBytes: 40960,
};

describe("Options component navigation and behaviors", () => {
  let send: ReturnType<typeof vi.fn>;
  let confirmMock: ReturnType<typeof vi.fn>;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(() => {
    vi.resetModules();
    confirmMock = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmMock);
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout, clearTimeout, innerHeight: 800, innerWidth: 1280,
      confirm: confirmMock,
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
    });
    vi.stubGlobal("document", { documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() } });
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "uuid-test") });

    send = vi.fn(async (message: { type: string; [key: string]: any }) => {
      if (message.type === "GET_SETTINGS") return { ...initialSettings };
      if (message.type === "GET_STORAGE_USAGE") return { ...initialStats };
      if (message.type === "SET_SETTINGS") return { ok: true };
      if (message.type === "TEST_PROVIDER") {
        if (message.provider?.baseURL?.includes("error")) {
          return { ok: false, error: "连接失败：网络不可达" };
        }
        return { ok: true };
      }
      if (message.type === "CLEAR_STORAGE_DATA") {
        if (message.target === "knowledge") {
          return { ok: false, error: "知识库正忙" };
        }
        return { ok: true };
      }
      if (message.type === "MCP_STATUS") {
        return { authorized: true, toolCount: 0, tools: [] };
      }
      if (message.type === "UPDATE_SETTINGS") {
        return { ok: true, settings: { ...initialSettings, ...message.patch } };
      }
      throw new Error("Unexpected message: " + message.type);
    });

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: send,
      },
      storage: {
        local: {
          get: vi.fn(),
          set: vi.fn(),
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
    });

    vi.doMock("@/ui/useTheme", () => ({
      useTheme: () => ["system", vi.fn()],
    }));
  });

  afterEach(() => {
    act(() => {
      for (const renderer of renderers) renderer.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("mounts all 10 categories simultaneously, displays 3 non-tab group headers, and switches active tab correctly", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Verify all 10 categories exist in nav
    const tabButtons = renderer.root.findAll((node) => node.props.role === "tab");
    expect(tabButtons).toHaveLength(10);

    // Verify 3 group headers exist and are not role=tab
    const groupModel = renderer.root.findByProps({ "data-testid": "options-category-group-model" });
    const groupTranslation = renderer.root.findByProps({ "data-testid": "options-category-group-translation" });
    const groupApp = renderer.root.findByProps({ "data-testid": "options-category-group-app" });
    expect(groupModel).toBeDefined();
    expect(groupTranslation).toBeDefined();
    expect(groupApp).toBeDefined();
    expect(groupModel.props.role).toBeUndefined();
    expect(groupTranslation.props.role).toBeUndefined();
    expect(groupApp.props.role).toBeUndefined();

    // Verify all 10 panels are mounted in DOM
    const panels = renderer.root.findAll((node) => node.props.role === "tabpanel");
    expect(panels).toHaveLength(10);

    // Initially, providers is active and not hidden; all other panels are hidden
    const providersPanel = panels.find((p) => p.props.id === "panel-providers");
    expect(providersPanel?.props.hidden).toBe(false);

    for (const category of CATEGORIES.filter((c) => c.id !== "providers")) {
      const otherPanel = panels.find((p) => p.props.id === "panel-" + category.id);
      expect(otherPanel?.props.hidden).toBe(true);
      expect(otherPanel?.props.className).toBe("hidden");
    }

    // Switch to subtitle category
    const subtitleTab = tabButtons.find((t) => t.props.id === "tab-subtitle");
    await act(async () => {
      subtitleTab?.props.onClick();
    });

    expect(providersPanel?.props.hidden).toBe(true);
    const subtitlePanel = panels.find((p) => p.props.id === "panel-subtitle");
    expect(subtitlePanel?.props.hidden).toBe(false);

    // Switch to appearance category
    const appearanceTab = tabButtons.find((t) => t.props.id === "tab-appearance");
    await act(async () => {
      appearanceTab?.props.onClick();
    });
    const appearancePanel = panels.find((p) => p.props.id === "panel-appearance");
    expect(appearancePanel?.props.hidden).toBe(false);
    expect(subtitlePanel?.props.hidden).toBe(true);

    // Switch using responsive dropdown
    const select = renderer.root.findByProps({ id: "category-select" });
    await act(async () => {
      select.props.onChange({ target: { value: "storage" } });
    });
    const storagePanel = panels.find((p) => p.props.id === "panel-storage");
    expect(storagePanel?.props.hidden).toBe(false);
    expect(appearancePanel?.props.hidden).toBe(true);
  });

  it("supports roving tabindex and keyboard traversal across groups and Home/End", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const getTabs = () => renderer.root.findAll((node) => node.props.role === "tab");
    let tabs = getTabs();
    expect(tabs).toHaveLength(10);
    // Initially providers is tabIndex 0, others -1
    expect(tabs[0]!.props.tabIndex).toBe(0);
    expect(tabs[1]!.props.tabIndex).toBe(-1);

    // Focus on last item of group 1: mcp (index 2)
    // Keydown ArrowDown traverses across to first item of group 2: sites (index 3)
    await act(async () => {
      tabs[2]!.props.onKeyDown({ key: "ArrowDown", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    const sitesTab = tabs.find((t) => t.props.id === "tab-sites");
    expect(sitesTab?.props["aria-selected"]).toBe(true);
    expect(sitesTab?.props.tabIndex).toBe(0);

    // Keydown ArrowUp traverses back across group boundary to mcp (index 2)
    await act(async () => {
      sitesTab!.props.onKeyDown({ key: "ArrowUp", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    const mcpTab = tabs.find((t) => t.props.id === "tab-mcp");
    expect(mcpTab?.props["aria-selected"]).toBe(true);

    // Keydown ArrowDown from knowledge (index 5, last in group 2) to prompts (index 6, first in group 3)
    const knowledgeTab = tabs.find((t) => t.props.id === "tab-knowledge");
    await act(async () => {
      knowledgeTab!.props.onKeyDown({ key: "ArrowDown", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    const promptsTab = tabs.find((t) => t.props.id === "tab-prompts");
    expect(promptsTab?.props["aria-selected"]).toBe(true);

    // Keydown ArrowUp from prompts (index 6) back to knowledge (index 5)
    await act(async () => {
      promptsTab!.props.onKeyDown({ key: "ArrowUp", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    expect(tabs.find((t) => t.props.id === "tab-knowledge")?.props["aria-selected"]).toBe(true);

    // Keydown End navigates to last category (storage, index 9)
    await act(async () => {
      tabs[0]!.props.onKeyDown({ key: "End", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    const storageTab = tabs.find((t) => t.props.id === "tab-storage");
    expect(storageTab?.props["aria-selected"]).toBe(true);

    // Keydown ArrowDown on last category (storage, index 9) wraps to first (providers, index 0)
    await act(async () => {
      storageTab!.props.onKeyDown({ key: "ArrowDown", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    expect(tabs[0]!.props["aria-selected"]).toBe(true);

    // Keydown ArrowUp on first category (providers, index 0) wraps to last (storage, index 9)
    await act(async () => {
      tabs[0]!.props.onKeyDown({ key: "ArrowUp", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    expect(tabs.find((t) => t.props.id === "tab-storage")?.props["aria-selected"]).toBe(true);

    // Keydown Home navigates to first category (providers, index 0)
    await act(async () => {
      storageTab!.props.onKeyDown({ key: "Home", preventDefault: vi.fn() });
    });
    tabs = getTabs();
    expect(tabs[0]!.props["aria-selected"]).toBe(true);
  });

  it("preserves form edits across category switches and submits full settings on save", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Edit provider name in providers
    const nameInput = renderer.root.findAllByType("input").find((i) => i.props.value === "OpenAI");
    expect(nameInput).toBeDefined();
    await act(async () => {
      nameInput?.props.onChange({ target: { value: "DeepSeek Custom" } });
    });

    // 2. Switch to asr panel and edit ASR settings
    const asrTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-asr");
    await act(async () => {
      asrTab?.props.onClick();
    });

    const asrCheckbox = renderer.root.findByProps({ id: "asr-enabled" });
    await act(async () => {
      asrCheckbox.props.onChange({ target: { checked: true } });
    });

    // 3. Switch back to providers
    const providersTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-providers");
    await act(async () => {
      providersTab?.props.onClick();
    });

    // Verify uncommitted edit is retained
    const updatedNameInput = renderer.root.findAllByType("input").find((i) => i.props.value === "DeepSeek Custom");
    expect(updatedNameInput).toBeDefined();

    // 4. Click Save
    const saveButton = renderer.root.findAllByType("button").find((b) => b.props.children === "保存设置");
    expect(saveButton).toBeDefined();
    await act(async () => {
      saveButton?.props.onClick();
      await Promise.resolve();
    });

    // Verify SET_SETTINGS received full settings with both edits
    const setCalls = send.mock.calls.filter(([m]) => m.type === "SET_SETTINGS");
    expect(setCalls).toHaveLength(1);
    const savedSettings: Settings = setCalls[0]![0].settings;
    expect(savedSettings.providers[0]?.name).toBe("DeepSeek Custom");
    expect(savedSettings.asr.enabled).toBe(true);

    // Verify saved feedback
    const savedIndicators = renderer.root.findAll((n) => n.children?.includes("已保存"));
    expect(savedIndicators.length).toBeGreaterThan(0);
  });

  it("handles provider connection testing feedback for success and failure", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Click test connection for default OpenAI
    const testButtons = renderer.root.findAllByType("button").filter((b) => b.props.children === "测试连接");
    expect(testButtons.length).toBeGreaterThan(0);

    await act(async () => {
      testButtons[0]!.props.onClick();
      await Promise.resolve();
    });

    expect(send.mock.calls.some(([m]) => m.type === "TEST_PROVIDER")).toBe(true);
    expect(renderer.root.findAll((n) => n.children?.includes("连接成功！模型响应正常。")).length).toBeGreaterThan(0);

    // Edit BaseURL to include error and test failure
    const urlInput = renderer.root.findAllByType("input").find((i) => i.props.value === "https://api.openai.com/v1");
    await act(async () => {
      urlInput?.props.onChange({ target: { value: "https://error.test/v1" } });
    });

    await act(async () => {
      testButtons[0]!.props.onClick();
      await Promise.resolve();
    });

    expect(renderer.root.findAll((n) => n.children?.includes("连接失败：网络不可达")).length).toBeGreaterThan(0);
  });

  it("handles data cleanup confirmation and error feedback", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Navigate to storage panel
    const storageTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-storage");
    await act(async () => {
      storageTab?.props.onClick();
    });

    // 1. Initial click shows in-place confirmation without sending message
    const clearTranscriptsBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "清空字幕缓存");
    await act(async () => {
      clearTranscriptsBtn?.props.onClick();
    });
    expect(send.mock.calls.some(([m]) => m.type === "CLEAR_STORAGE_DATA")).toBe(false);

    // Confirmation row appears with "确认清空" and "取消"
    let confirmBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "确认清空");
    const cancelBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "取消");
    expect(confirmBtn).toBeDefined();
    expect(cancelBtn).toBeDefined();

    // 2. Clicking cancel dismisses confirmation without sending message
    await act(async () => {
      cancelBtn?.props.onClick();
    });
    expect(send.mock.calls.some(([m]) => m.type === "CLEAR_STORAGE_DATA")).toBe(false);
    expect(renderer.root.findAllByType("button").find((b) => b.props.children === "确认清空")).toBeUndefined();

    // 3. Click again and confirm cleanup sends CLEAR_STORAGE_DATA
    const clearTranscriptsBtnAgain = renderer.root.findAllByType("button").find((b) => b.props.children === "清空字幕缓存");
    await act(async () => {
      clearTranscriptsBtnAgain?.props.onClick();
    });
    confirmBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "确认清空");
    await act(async () => {
      confirmBtn?.props.onClick();
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([m]) => m.type === "CLEAR_STORAGE_DATA" && m.target === "transcripts")).toBe(true);

    // 4. Failed cleanup displays error alert
    const clearKnowledgeBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "清空个人知识库");
    await act(async () => {
      clearKnowledgeBtn?.props.onClick();
    });
    const confirmKnowledgeBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "确认清空");
    await act(async () => {
      confirmKnowledgeBtn?.props.onClick();
      await Promise.resolve();
    });

    const errorAlert = renderer.root.findByProps({ role: "alert" });
    expect(errorAlert.children).toContain("清理失败：");
    expect(errorAlert.children).toContain("知识库正忙");

    // Assert window.confirm was never called
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("modifies subtitle settings in panel-subtitle and export settings in panel-sessions separately and submits them on save", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Navigate to subtitle panel (字幕与翻译)
    const subtitleTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-subtitle");
    await act(async () => {
      subtitleTab?.props.onClick();
    });

    // Verify subtitle panel text and scope descriptions
    const subtitlePanel = renderer.root.findByProps({ id: "panel-subtitle" });
    const allText = JSON.stringify(renderer.toJSON());
    expect(allText).toContain("首选字幕语言");
    // Terse page: no explanatory essays under the controls
    expect(allText).not.toContain("驱动 AI 翻译请求与译文缓存匹配");
    expect(allText).not.toContain("实时改变侧栏字幕正文及译文字号");
    expect(allText).toContain("翻译成");
    expect(allText).toContain("默认双语字幕");
    expect(allText).toContain("打开侧栏时自动抓取当前视频字幕");

    // Toggle autoFetchOnLoad
    const autoFetchCheckbox = subtitlePanel.findByProps({ id: "auto-fetch-on-load" });
    await act(async () => {
      autoFetchCheckbox.props.onChange({ target: { checked: true } });
    });

    // Toggle bilingual checkbox
    const bilingualCheckbox = subtitlePanel.findByProps({ id: "subtitle-bilingual" });
    await act(async () => {
      bilingualCheckbox.props.onChange({ target: { checked: true } });
    });

    // Change preferred subtitle language
    const languageSelect = subtitlePanel.findAllByType("select").find((s) => s.props.value === "zh-CN");
    await act(async () => {
      languageSelect?.props.onChange({ target: { value: "en" } });
    });

    // Change target language to Japanese
    const targetLangSelect = subtitlePanel.findAllByType("select").find((s) => s.props.value === "zh-CN");
    await act(async () => {
      targetLangSelect?.props.onChange({ target: { value: "ja" } });
    });

    // Change fontSize to lg via SegmentedRadio
    const fontRadioLg = subtitlePanel
      .findAllByType("button")
      .find((b) => b.props.role === "radio" && b.props.children === "大");
    expect(fontRadioLg).toBeDefined();
    await act(async () => {
      fontRadioLg?.props.onClick();
    });

    // 2. Navigate to sessions panel (会话与导出)
    const sessionsTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-sessions");
    await act(async () => {
      sessionsTab?.props.onClick();
    });

    const sessionsPanel = renderer.root.findByProps({ id: "panel-sessions" });
    const sessionsText = JSON.stringify(renderer.toJSON());
    expect(sessionsText).not.toContain("导出入口提供明确的默认格式快捷操作");
    expect(sessionsText).not.toContain("SRT/VTT 必须保留时轴");
    expect(sessionsText).toContain("保存对话记录");
    expect(sessionsText).toContain("自动命名会话");

    // Toggle saveHistory to false
    const saveHistoryCheckbox = sessionsPanel.findByProps({ id: "chat-save-history" });
    await act(async () => {
      saveHistoryCheckbox.props.onChange({ target: { checked: false } });
    });

    // Change default export format to SRT
    const exportFormatSelect = sessionsPanel.findAllByType("select").find((s) => s.props.value === "markdown");
    await act(async () => {
      exportFormatSelect?.props.onChange({ target: { value: "srt" } });
    });

    // Toggle includeTimestamps to false
    const tsCheckbox = sessionsPanel.findByProps({ id: "export-include-timestamps" });
    await act(async () => {
      tsCheckbox.props.onChange({ target: { checked: false } });
    });

    // Click Save
    const saveButton = renderer.root.findAllByType("button").find((b) => b.props.children === "保存设置");
    await act(async () => {
      saveButton?.props.onClick();
      await Promise.resolve();
    });

    const setCalls = send.mock.calls.filter(([m]) => m.type === "SET_SETTINGS");
    expect(setCalls).toHaveLength(1);
    const saved: Settings = setCalls[0]![0].settings;
    expect(saved.language).toBe("en");
    expect(saved.autoFetchOnLoad).toBe(true);
    expect(saved.subtitle.bilingual).toBe(true);
    expect(saved.subtitle.targetLang).toBe("ja");
    expect(saved.subtitle.fontSize).toBe("lg");
    expect(saved.chat.saveHistory).toBe(false);
    expect(saved.export.defaultFormat).toBe("srt");
    expect(saved.export.includeTimestamps).toBe(false);
  });

  it("renders theme in panel-appearance and autoIndex in panel-knowledge and saves them into original Settings keys", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Navigate to appearance tab
    const appearanceTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-appearance");
    await act(async () => {
      appearanceTab?.props.onClick();
    });

    const appearancePanel = renderer.root.findByProps({ id: "panel-appearance" });
    const themeRadios = appearancePanel.findAllByType("button").filter((b) => b.props.role === "radio");
    expect(themeRadios).toHaveLength(3);
    const systemRadio = themeRadios.find((b) => b.props["aria-checked"] === true);
    expect(systemRadio).toBeDefined();
    expect(systemRadio).toBe(themeRadios[0]);

    const darkRadio = themeRadios.find((b) =>
      b.findAll((node) => node.props.children === "深色").length > 0
    );
    expect(darkRadio).toBeDefined();
    await act(async () => {
      darkRadio?.props.onClick();
    });
    expect(send.mock.calls.some(([m]) => m.type === "UPDATE_SETTINGS" && m.patch?.theme === "dark")).toBe(true);

    // 2. Navigate to knowledge tab
    const knowledgeTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-knowledge");
    await act(async () => {
      knowledgeTab?.props.onClick();
    });

    const knowledgePanel = renderer.root.findByProps({ id: "panel-knowledge" });
    const autoIndexCheckbox = knowledgePanel.findAllByType("input").find((input) => input.props.id === "knowledge-auto-index");
    expect(autoIndexCheckbox?.props.role).toBe("switch");
    expect(autoIndexCheckbox?.props.checked).toBe(false);
    await act(async () => {
      autoIndexCheckbox?.props.onChange({ target: { checked: true } });
    });

    // 3. Click Save
    const saveButton = renderer.root.findAllByType("button").find((b) => b.props.children === "保存设置");
    await act(async () => {
      saveButton?.props.onClick();
      await Promise.resolve();
    });

    const setCalls = send.mock.calls.filter(([m]) => m.type === "SET_SETTINGS");
    expect(setCalls).toHaveLength(1);
    const saved: Settings = setCalls[0]![0].settings;
    expect(saved.theme).toBe("dark");
    expect(saved.knowledgeBase.autoIndex).toBe(true);
  });

  it("renders Bailian ASR configuration copy, placeholders, and hints correctly and allows editing", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Navigate to ASR tab
    const asrTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-asr");
    await act(async () => {
      asrTab?.props.onClick();
    });

    // Enable ASR to inspect input controls
    const asrCheckbox = renderer.root.findByProps({ id: "asr-enabled" });
    await act(async () => {
      asrCheckbox.props.onChange({ target: { checked: true } });
    });

    const asrPanel = renderer.root.findByProps({ id: "panel-asr" });
    const allText = JSON.stringify(renderer.toJSON());

    // Verify Bailian semantics and endpoint explanations
    expect(allText).toContain("阿里云百炼");
    // The endpoint path is the extension's business, not something to read here
    expect(allText).not.toContain("/api/v1/services/aigc/multimodal-generation/generation");
    expect(allText).not.toContain("兼容 OpenAI 的 /audio/transcriptions");

    // Check placeholder on Base URL
    const baseUrlInput = asrPanel
      .findAllByType("input")
      .find((i) => i.props.placeholder === "https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com");
    expect(baseUrlInput).toBeDefined();

    // Check placeholder on Model
    const modelInput = asrPanel
      .findAllByType("input")
      .find((i) => i.props.placeholder === "qwen-audio-3.0-asr-flash");
    expect(modelInput).toBeDefined();

    // The language option explains itself; no hint essay
    expect(allText).toContain("自动检测");
    expect(allText).not.toContain("识别提示");

    // Edit ASR fields
    await act(async () => {
      baseUrlInput?.props.onChange({ target: { value: "https://my-ws.cn-beijing.maas.aliyuncs.com" } });
    });
    await act(async () => {
      modelInput?.props.onChange({ target: { value: "qwen-audio-3.0-asr-flash" } });
    });

    const langSelect = asrPanel.findByType("select");
    await act(async () => {
      langSelect.props.onChange({ target: { value: "zh" } });
    });

    // Save settings
    const saveButton = renderer.root.findAllByType("button").find((b) => b.props.children === "保存设置");
    await act(async () => {
      saveButton?.props.onClick();
      await Promise.resolve();
    });

    const setCalls = send.mock.calls.filter(([m]) => m.type === "SET_SETTINGS");
    const lastCall = setCalls[setCalls.length - 1];
    expect(lastCall![0].settings.asr.baseURL).toBe("https://my-ws.cn-beijing.maas.aliyuncs.com");
    expect(lastCall![0].settings.asr.model).toBe("qwen-audio-3.0-asr-flash");
    expect(lastCall![0].settings.asr.language).toBe("zh");
  });

  it("allows setting non-active provider as active via 设为当前使用 and includes it on save", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1. Add a second provider (DeepSeek)
    const addPresetBtn = renderer.root
      .findAllByType("button")
      .find((b) => b.children.some((c) => typeof c === "string" && c.includes("DeepSeek")));
    expect(addPresetBtn).toBeDefined();
    await act(async () => {
      addPresetBtn?.props.onClick();
    });

    const providersPanel = renderer.root.findByProps({ id: "panel-providers" });
    const setActiveBtn = providersPanel
      .findAllByType("button")
      .find((b) => b.props.children === "设为当前使用");
    expect(setActiveBtn).toBeDefined();

    // Click "设为当前使用"
    await act(async () => {
      setActiveBtn?.props.onClick();
    });

    // DeepSeek should now display "当前使用"
    const currentActiveBadges = providersPanel.findAll((n) => n.children?.includes("当前使用"));
    expect(currentActiveBadges.length).toBeGreaterThan(0);

    // Save settings
    const saveButton = renderer.root.findAllByType("button").find((b) => b.props.children === "保存设置");
    await act(async () => {
      saveButton?.props.onClick();
      await Promise.resolve();
    });

    const setCalls = send.mock.calls.filter(([m]) => m.type === "SET_SETTINGS");
    const lastCall = setCalls[setCalls.length - 1];
    const addedProvider = lastCall![0].settings.providers.find((provider: Settings['providers'][number]) => provider.name === "DeepSeek");
    expect(addedProvider).toBeDefined();
    expect(lastCall![0].settings.activeProviderId).toBe(addedProvider!.id);
  });

  it("renders accessible Switch with role=switch and preserves id", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch to subtitle panel
    const subtitleTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-subtitle");
    await act(async () => {
      subtitleTab?.props.onClick();
    });

    const switchInput = renderer.root
      .findAllByType("input")
      .find((i) => i.props.id === "auto-fetch-on-load");
    expect(switchInput).toBeDefined();
    expect(switchInput?.props.type).toBe("checkbox");
    expect(switchInput?.props.role).toBe("switch");
  });

  it("toggles SecretInput password and text visibility with aria-pressed updates", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const keyInput = renderer.root
      .findAllByType("input")
      .find((i) => i.props.id === "provider-api-key-prov-1");
    expect(keyInput).toBeDefined();
    expect(keyInput?.props.type).toBe("password");

    const eyeButton = renderer.root.findAllByType("button").find((b) => b.props["aria-label"] === "显示密钥");
    expect(eyeButton).toBeDefined();
    expect(eyeButton?.props["aria-pressed"]).toBe(false);

    // Click eye button
    await act(async () => {
      eyeButton?.props.onClick();
    });

    const keyInputText = renderer.root
      .findAllByType("input")
      .find((i) => i.props.id === "provider-api-key-prov-1");
    expect(keyInputText?.props.type).toBe("text");

    const hideButton = renderer.root.findAllByType("button").find((b) => b.props["aria-label"] === "隐藏密钥");
    expect(hideButton).toBeDefined();
    expect(hideButton?.props["aria-pressed"]).toBe(true);
  });

  it("renders exactly one '保存设置' button in the unified sticky header", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const saveButtons = renderer.root.findAllByType("button").filter((b) => b.props.children === "保存设置");
    expect(saveButtons).toHaveLength(1);
  });

  it("main.tsx renders without setting a skin attribute", async () => {
    const renderMock = vi.fn();
    vi.doMock("react-dom/client", () => ({
      default: {
        createRoot: vi.fn(() => ({
          render: renderMock,
        })),
      },
    }));
    vi.doMock("./Options", () => ({
      Options: () => null,
    }));
    const dataset: Record<string, string> = {};
    vi.stubGlobal("document", {
      documentElement: {
        dataset,
      },
      getElementById: vi.fn(() => ({})),
    });

    await import("./main");

    expect(dataset.skin).toBeUndefined();
    expect(renderMock).toHaveBeenCalledTimes(1);
  });

  it("theme cards support roving tabindex and keyboard navigation", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Navigate to appearance tab
    const appearanceTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-appearance");
    await act(async () => {
      appearanceTab?.props.onClick();
    });

    const appearancePanel = renderer.root.findByProps({ id: "panel-appearance" });
    const themeRadios = appearancePanel.findAllByType("button").filter((b) => b.props.role === "radio");
    expect(themeRadios).toHaveLength(3);

    // Initial: system is checked (tabIndex 0), others -1
    expect(themeRadios[0]!.props["aria-checked"]).toBe(true);
    expect(themeRadios[0]!.props.tabIndex).toBe(0);
    expect(themeRadios[1]!.props["aria-checked"]).toBe(false);
    expect(themeRadios[1]!.props.tabIndex).toBe(-1);

    // Press ArrowRight moves to light
    await act(async () => {
      themeRadios[0]!.props.onKeyDown({ key: "ArrowRight", preventDefault: vi.fn() });
    });
    const updatedRadios = appearancePanel.findAllByType("button").filter((b) => b.props.role === "radio");
    expect(updatedRadios[1]!.props["aria-checked"]).toBe(true);
    expect(updatedRadios[1]!.props.tabIndex).toBe(0);
  });

  it("disables cleanup buttons while clearance is in-flight", async () => {
    let resolveClear!: (val: any) => void;
    send.mockImplementation(async (msg: any) => {
      if (msg.type === "CLEAR_STORAGE_DATA") {
        return new Promise((res) => {
          resolveClear = res;
        });
      }
      if (msg.type === "GET_SETTINGS") return { ...initialSettings };
      if (msg.type === "GET_STORAGE_USAGE") return { ...initialStats };
      if (msg.type === "SET_SETTINGS") return { ok: true };
      return { ok: true };
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const storageTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-storage");
    await act(async () => {
      storageTab?.props.onClick();
    });

    const clearTranscriptsBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "清空字幕缓存");
    await act(async () => {
      clearTranscriptsBtn?.props.onClick();
    });

    const confirmBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "确认清空");
    expect(confirmBtn).toBeDefined();

    // Trigger clear while unresolved
    let clearPromise: Promise<void>;
    act(() => {
      clearPromise = confirmBtn?.props.onClick();
    });

    // While in-flight, confirmBtn should be disabled
    expect(confirmBtn?.props.disabled).toBe(true);

    // Resolve in-flight request
    await act(async () => {
      resolveClear({ ok: true });
      await clearPromise;
    });
  });

});
