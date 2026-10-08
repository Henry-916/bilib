import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearTranscriptCache = vi.fn(async (_options?: unknown): Promise<void> => {});
const clearTranscriptsFromDB = vi.fn(async (): Promise<void> => {});
const clearKnowledgeBase = vi.fn(async (): Promise<void> => {});
const dbClear = vi.fn(async (): Promise<void> => {});

vi.mock('@/core/storage', () => ({
  clearTranscriptCache,
  getSettings: vi.fn(),
  loadTranscript: vi.fn(),
  loadVideoInfo: vi.fn(),
  saveTranscript: vi.fn(),
  saveVideoInfo: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));
vi.mock('@/core/db', () => ({
  STORES: {
    conversations: 'conversations',
    messages: 'messages',
  },
  dbClear,
}));
vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB,
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(),
}));
vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase,
  deleteKnowledgeDocument: vi.fn(),
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));
vi.mock('@/core/repositories/conversations', () => ({
  deleteUnansweredConversations: vi.fn(async () => []),
  createConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getConversation: vi.fn(),
  getConversationStats: vi.fn(),
  listConversations: vi.fn(),
  listMessages: vi.fn(),
  saveMessage: vi.fn(),
  updateConversation: vi.fn(),
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const { clearStorageData } = await import('@/entrypoints/background');

describe('background storage cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clears IndexedDB transcripts and transcript cache while preserving video metadata', async () => {
    await expect(clearStorageData('transcripts')).resolves.toEqual({ ok: true });

    expect(clearTranscriptsFromDB).toHaveBeenCalledOnce();
    expect(clearTranscriptCache).toHaveBeenCalledWith({ removeVideoMetadata: false });
    expect(dbClear).not.toHaveBeenCalled();
    expect(clearKnowledgeBase).not.toHaveBeenCalled();
  });

  it('clears conversations and messages stores, including orphan messages', async () => {
    await expect(clearStorageData('conversations')).resolves.toEqual({ ok: true });

    expect(dbClear).toHaveBeenCalledTimes(2);
    expect(dbClear).toHaveBeenNthCalledWith(1, 'conversations');
    expect(dbClear).toHaveBeenNthCalledWith(2, 'messages');
    expect(clearTranscriptsFromDB).not.toHaveBeenCalled();
    expect(clearKnowledgeBase).not.toHaveBeenCalled();
  });

  it('clears all data and removes video cache metadata', async () => {
    await expect(clearStorageData('all')).resolves.toEqual({ ok: true });

    expect(clearTranscriptsFromDB).toHaveBeenCalledOnce();
    expect(clearTranscriptCache).toHaveBeenCalledWith({ removeVideoMetadata: true });
    expect(dbClear).toHaveBeenCalledWith('conversations');
    expect(dbClear).toHaveBeenCalledWith('messages');
    expect(clearKnowledgeBase).toHaveBeenCalledOnce();
  });

  it('waits for every deletion before returning success', async () => {
    let releaseCache!: () => void;
    clearTranscriptCache.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        releaseCache = resolve;
      }),
    );

    let settled = false;
    const result = clearStorageData('all').then((response) => {
      settled = true;
      return response;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    releaseCache();
    await expect(result).resolves.toEqual({ ok: true });
  });

  it('returns a failure response when any cleanup operation fails', async () => {
    clearKnowledgeBase.mockRejectedValueOnce(new Error('knowledge database unavailable'));

    await expect(clearStorageData('knowledge')).resolves.toEqual({
      ok: false,
      error: 'knowledge database unavailable',
    });
  });
});
