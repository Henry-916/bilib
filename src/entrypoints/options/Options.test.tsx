import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings, StorageUsageInfo } from "@/core/messaging";
import { CATEGORIES, Options } from "./Options";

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

  it("mounts all 8 categories simultaneously and switches active tab correctly", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Verify all 8 categories exist in nav
    const tabButtons = renderer.root.findAll((node) => node.props.role === "tab");
    expect(tabButtons).toHaveLength(8);

    // Verify all 8 panels are mounted in DOM
    const panels = renderer.root.findAll((node) => node.props.role === "tabpanel");
    expect(panels).toHaveLength(8);

    // Initially, providers is active and not hidden; all other panels are hidden
    const providersPanel = panels.find((p) => p.props.id === "panel-providers");
    expect(providersPanel?.props.hidden).toBe(false);

    for (const category of CATEGORIES.filter((c) => c.id !== "providers")) {
      const otherPanel = panels.find((p) => p.props.id === "panel-" + category.id);
      expect(otherPanel?.props.hidden).toBe(true);
      expect(otherPanel?.props.className).toBe("hidden");
    }

    // Switch to asr category
    const asrTab = tabButtons.find((t) => t.props.id === "tab-asr");
    await act(async () => {
      asrTab?.props.onClick();
    });

    expect(providersPanel?.props.hidden).toBe(true);
    const asrPanel = panels.find((p) => p.props.id === "panel-asr");
    expect(asrPanel?.props.hidden).toBe(false);

    // Switch using responsive dropdown
    const select = renderer.root.findByProps({ id: "category-select" });
    await act(async () => {
      select.props.onChange({ target: { value: "storage" } });
    });
    const storagePanel = panels.find((p) => p.props.id === "panel-storage");
    expect(storagePanel?.props.hidden).toBe(false);
    expect(asrPanel?.props.hidden).toBe(true);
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

    const asrSpan = renderer.root.findAllByType("span").find((s) => s.props.children === "启用语音识别功能");
    const asrCheckbox = asrSpan?.parent?.findByType("input");
    await act(async () => {
      asrCheckbox?.props.onChange({ target: { checked: true } });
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

    // 1. Cancelled confirm does not clear data
    confirmMock.mockReturnValueOnce(false);
    const clearTranscriptsBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "清空字幕缓存");
    await act(async () => {
      clearTranscriptsBtn?.props.onClick();
    });
    expect(send.mock.calls.some(([m]) => m.type === "CLEAR_STORAGE_DATA")).toBe(false);

    // 2. Confirmed cleanup sends CLEAR_STORAGE_DATA
    confirmMock.mockReturnValueOnce(true);
    await act(async () => {
      clearTranscriptsBtn?.props.onClick();
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([m]) => m.type === "CLEAR_STORAGE_DATA" && m.target === "transcripts")).toBe(true);

    // 3. Failed cleanup displays error alert
    confirmMock.mockReturnValueOnce(true);
    const clearKnowledgeBtn = renderer.root.findAllByType("button").find((b) => b.props.children === "清空个人知识库");
    await act(async () => {
      clearKnowledgeBtn?.props.onClick();
      await Promise.resolve();
    });

    const errorAlert = renderer.root.findByProps({ role: "alert" });
    expect(errorAlert.children).toContain("清理失败：");
    expect(errorAlert.children).toContain("知识库正忙");
  });

  it("modifies subtitle and export settings and submits them on save with clear scope descriptions", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Options />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Navigate to sessions panel (会话与字幕及导出)
    const sessionsTab = renderer.root.findAll((node) => node.props.role === "tab").find((t) => t.props.id === "tab-sessions");
    await act(async () => {
      sessionsTab?.props.onClick();
    });

    // Verify scope descriptions are rendered
    const allText = JSON.stringify(renderer.toJSON());
    expect(allText).toContain("驱动 AI 翻译请求与译文缓存匹配");
    expect(allText).toContain("实时改变侧栏字幕正文及译文字号");
    expect(allText).toContain("导出入口提供明确的默认格式快捷操作");
    expect(allText).toContain("应用于字幕 TXT、Markdown 及双语版本；SRT/VTT 必须保留时轴");

    // Toggle bilingual checkbox
    const bilingualSpan = renderer.root.findAllByType("span").find((s) => s.props.children === "默认双语字幕");
    const bilingualCheckbox = bilingualSpan?.parent?.findByType("input");
    await act(async () => {
      bilingualCheckbox?.props.onChange({ target: { checked: true } });
    });

    // Change target language to Japanese
    const targetLangSelect = renderer.root.findAllByType("select").find((s) => s.props.value === "zh-CN");
    await act(async () => {
      targetLangSelect?.props.onChange({ target: { value: "ja" } });
    });

    // Change fontSize to lg
    const fontSizeSelect = renderer.root.findAllByType("select").find((s) => s.props.value === "sm");
    await act(async () => {
      fontSizeSelect?.props.onChange({ target: { value: "lg" } });
    });

    // Change default export format to SRT
    const exportFormatSelect = renderer.root.findAllByType("select").find((s) => s.props.value === "markdown");
    await act(async () => {
      exportFormatSelect?.props.onChange({ target: { value: "srt" } });
    });

    // Toggle includeTimestamps to false
    const tsSpan = renderer.root.findAllByType("span").find((s) => s.props.children === "导出时包含时间戳");
    const tsCheckbox = tsSpan?.parent?.findByType("input");
    await act(async () => {
      tsCheckbox?.props.onChange({ target: { checked: false } });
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
    expect(saved.subtitle.bilingual).toBe(true);
    expect(saved.subtitle.targetLang).toBe("ja");
    expect(saved.subtitle.fontSize).toBe("lg");
    expect(saved.export.defaultFormat).toBe("srt");
    expect(saved.export.includeTimestamps).toBe(false);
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
    const asrSpan = renderer.root.findAllByType("span").find((s) => s.props.children === "启用语音识别功能");
    const asrCheckbox = asrSpan?.parent?.findByType("input");
    await act(async () => {
      asrCheckbox?.props.onChange({ target: { checked: true } });
    });

    const asrPanel = renderer.root.findByProps({ id: "panel-asr" });
    const allText = JSON.stringify(renderer.toJSON());

    // Verify Bailian semantics and endpoint explanations
    expect(allText).toContain("阿里云百炼");
    expect(allText).toContain("/api/v1/services/aigc/multimodal-generation/generation");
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

    // Check language hint explanation
    expect(allText).toContain("自动检测");
    expect(allText).toContain("识别提示");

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
});
