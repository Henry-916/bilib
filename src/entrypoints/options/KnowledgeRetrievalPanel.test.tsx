import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type SemanticIndexStatus, type Settings } from '@/core/messaging';
import { Options } from './Options';

const lexicalStatus: SemanticIndexStatus = {
  mode: 'lexical',
  configured: false,
  readiness: 'disabled',
  counts: null,
  job: { running: false },
};

describe('Knowledge retrieval settings', () => {
  let send: ReturnType<typeof vi.fn>;
  let status: SemanticIndexStatus;
  let renderer: ReactTestRenderer | null = null;

  beforeEach(() => {
    status = lexicalStatus;
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      confirm: vi.fn(() => true),
    });
    vi.stubGlobal('document', { documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() } });
    send = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { ...DEFAULT_SETTINGS };
        case 'GET_STORAGE_USAGE':
          return { transcriptsCount: 0, conversationsCount: 0, messagesCount: 0, estimatedBytes: 0 };
        case 'SET_SETTINGS':
          return { ok: true };
        case 'GET_SEMANTIC_INDEX_STATUS':
          return { ok: true, status };
        case 'TEST_EMBEDDING':
          return { ok: true, dimensions: 1536 };
        case 'REBUILD_SEMANTIC_INDEX':
          return { ok: true, status: { ...status, readiness: 'building', job: { running: true, progress: { total: 10, embedded: 2, skipped: 0, reused: 0 } } } };
        case 'CANCEL_SEMANTIC_INDEX_REBUILD':
          return { ok: true, status: { ...status, job: { running: false, cancelled: true } } };
        default:
          throw new Error(`Unexpected message: ${message.type}`);
      }
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage: send }, storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(), onChanged: { addListener: vi.fn(), removeListener: vi.fn() } } } });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openKnowledgeTab(): Promise<ReactTestInstance> {
    await act(async () => {
      renderer = create(<Options />);
      await Promise.resolve();
    });
    const tab = renderer!.root.findAll((node) => node.props.role === 'tab').find((node) => node.props.id === 'tab-knowledge')!;
    await act(async () => {
      tab.props.onClick();
      await Promise.resolve();
    });
    return renderer!.root.findByProps({ id: 'panel-knowledge' });
  }

  const text = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
  const button = (root: ReactTestInstance, label: string) =>
    root.findAllByType('button').find((node) => text(node) === label)!;
  const input = (root: ReactTestInstance, label: string) => root.findByProps({ 'aria-label': label });

  it('defaults to lexical, explains what Hybrid sends, and only reads index status when the tab is open', async () => {
    await act(async () => {
      renderer = create(<Options />);
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([message]) => message.type === 'GET_SEMANTIC_INDEX_STATUS')).toBe(false);

    const tab = renderer!.root.findAll((node) => node.props.role === 'tab').find((node) => node.props.id === 'tab-knowledge')!;
    expect(text(tab)).toContain('知识库检索');
    await act(async () => {
      tab.props.onClick();
      await Promise.resolve();
    });
    const panel = renderer!.root.findByProps({ id: 'panel-knowledge' });
    const radios = panel.findAll((node) => node.type === 'input' && node.props.type === 'radio');
    expect(radios.map((radio) => [radio.props.value, radio.props.checked])).toEqual([['lexical', true], ['hybrid', false]]);
    expect(text(panel.findByProps({ 'data-testid': 'hybrid-privacy-notice' }))).toContain('字幕片段和你的提问会发送到下方的 Embedding 服务');
    expect(send.mock.calls.some(([message]) => message.type === 'GET_SEMANTIC_INDEX_STATUS')).toBe(true);
    expect(text(panel.findByProps({ 'data-testid': 'semantic-index-readiness' }))).toBe('未启用');
    expect(button(panel, '重建语义索引').props.disabled).toBe(true);
  });

  it('saves the Hybrid mode and embedding endpoint with the rest of the settings', async () => {
    const panel = await openKnowledgeTab();
    const hybrid = panel.findAll((node) => node.type === 'input' && node.props.value === 'hybrid')[0]!;
    await act(async () => hybrid.props.onChange());
    await act(async () => input(panel, 'Embedding Base URL').props.onChange({ target: { value: 'https://api.openai.com/v1' } }));
    await act(async () => input(panel, 'Embedding 模型').props.onChange({ target: { value: 'text-embedding-3-small' } }));
    await act(async () => input(panel, 'Embedding API 密钥').props.onChange({ target: { value: 'sk-e' } }));
    await act(async () => input(panel, '向量维度').props.onChange({ target: { value: '512' } }));
    await act(async () => input(panel, '相关性阈值').props.onChange({ target: { value: '0.5' } }));

    await act(async () => {
      button(renderer!.root, '保存设置').props.onClick();
      await Promise.resolve();
    });
    const saved = send.mock.calls.find(([message]) => message.type === 'SET_SETTINGS')![0].settings as Settings;
    expect(saved.knowledgeBase).toEqual({
      autoIndex: true,
      retrievalMode: 'hybrid',
      embedding: {
        baseURL: 'https://api.openai.com/v1',
        apiKey: 'sk-e',
        model: 'text-embedding-3-small',
        dimensions: 512,
        batchSize: 10,
        minSimilarity: 0.5,
      },
    });
  });

  it('tests the connection with the form values and reports the vector dimensions', async () => {
    const panel = await openKnowledgeTab();
    expect(button(panel, '测试连接').props.disabled).toBe(true);
    await act(async () => input(panel, 'Embedding Base URL').props.onChange({ target: { value: 'https://e.test/v1' } }));
    await act(async () => input(panel, 'Embedding 模型').props.onChange({ target: { value: 'bge-m3' } }));
    const refreshed = renderer!.root.findByProps({ id: 'panel-knowledge' });
    await act(async () => {
      button(refreshed, '测试连接').props.onClick();
      await Promise.resolve();
    });
    const call = send.mock.calls.find(([message]) => message.type === 'TEST_EMBEDDING')![0];
    expect(call.embedding).toMatchObject({ baseURL: 'https://e.test/v1', model: 'bge-m3' });
    expect(text(renderer!.root.findByProps({ id: 'panel-knowledge' }))).toContain('连接成功，向量维度 1536。');
  });

  it('shows index coverage and starts / stops a rebuild from saved Hybrid settings', async () => {
    status = {
      mode: 'hybrid',
      configured: true,
      readiness: 'partial',
      counts: { totalChunks: 10, fresh: 6, stale: 1, missing: 3, orphaned: 0 },
      job: { running: false, lastError: 'HTTP 429' },
    };
    const panel = await openKnowledgeTab();
    expect(text(panel.findByProps({ 'data-testid': 'semantic-index-readiness' }))).toBe('部分完成');
    expect(text(panel.findByProps({ 'data-testid': 'semantic-index-counts' }))).toBe('6 / 10 个知识片段已有可用向量，1 个已过期，3 个尚未建立');
    expect(text(panel)).toContain('上次建立未完成：HTTP 429');

    await act(async () => {
      button(panel, '重建语义索引').props.onClick();
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([message]) => message.type === 'REBUILD_SEMANTIC_INDEX')).toBe(true);
    const building = renderer!.root.findByProps({ id: 'panel-knowledge' });
    expect(text(building.findByProps({ 'data-testid': 'semantic-index-readiness' }))).toBe('建立中');
    expect(text(building)).toContain('正在建立：2 / 10');

    await act(async () => {
      button(building, '停止建立').props.onClick();
      await Promise.resolve();
    });
    expect(send.mock.calls.some(([message]) => message.type === 'CANCEL_SEMANTIC_INDEX_REBUILD')).toBe(true);
  });
});
