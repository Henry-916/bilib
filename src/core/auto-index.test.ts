import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeDocument } from './repositories/knowledge';
import type { Source } from './domain';
import type { Transcript } from './transcript';

const getSettingsMock = vi.fn();
const getKnowledgeDocumentMock = vi.fn();
const indexSourceTranscriptMock = vi.fn();
const recordSourceKnowledgeFailureMock = vi.fn();
const getSourceByVideoMock = vi.fn();
const hasSourceMembershipMock = vi.fn();

vi.mock('./storage', () => ({ getSettings: (...args: unknown[]) => getSettingsMock(...args) }));
vi.mock('./repositories/knowledge', () => ({
  computeTranscriptVersion: (transcript: Transcript) => `version:${transcript.cues.length}`,
  getKnowledgeDocument: (...args: unknown[]) => getKnowledgeDocumentMock(...args),
  indexSourceTranscript: (...args: unknown[]) => indexSourceTranscriptMock(...args),
  recordSourceKnowledgeFailure: (...args: unknown[]) => recordSourceKnowledgeFailureMock(...args),
}));
vi.mock('./repositories/sources', () => ({
  getSourceByVideo: (...args: unknown[]) => getSourceByVideoMock(...args),
  hasSourceMembership: (...args: unknown[]) => hasSourceMembershipMock(...args),
}));

const {
  autoIndexTranscript,
  resetAutoIndexStateForTesting,
} = await import('./auto-index');

const transcript: Transcript = {
  tid: 'youtube',
  vid: 'auto-index-video',
  source: 'native',
  lang: 'en',
  fetchedAt: 1,
  cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'searchable content' }],
};

const source: Source = {
  id: 'persisted-source-id',
  type: 'video',
  canonicalKey: 'video:youtube:auto-index-video',
  title: 'Auto-index source',
  url: 'https://example.test/auto-index-video',
  video: { tid: 'youtube', vid: 'auto-index-video' },
  createdAt: 1,
  updatedAt: 1,
};

const indexedDocument: KnowledgeDocument = {
  id: 'doc_youtube:auto-index-video',
  sourceId: source.id,
  videoKey: 'youtube:auto-index-video',
  title: source.title,
  url: source.url,
  lang: transcript.lang,
  cuesCount: 1,
  chunksCount: 1,
  createdAt: 1,
  updatedAt: 2,
  status: 'indexed',
  transcriptVersion: 'version:1',
};

describe('membership-aware auto-index', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAutoIndexStateForTesting();
    getSettingsMock.mockResolvedValue({ knowledgeBase: { autoIndex: true } });
    getKnowledgeDocumentMock.mockResolvedValue(null);
  });

  it('skips without a persisted Source and never creates Knowledge', async () => {
    getSourceByVideoMock.mockResolvedValueOnce(null);

    await expect(
      autoIndexTranscript({
        video: { tid: transcript.tid, vid: transcript.vid },
        title: 'Video',
        url: transcript.tid,
        transcript,
      }),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'source-not-found' });

    expect(hasSourceMembershipMock).not.toHaveBeenCalled();
    expect(indexSourceTranscriptMock).not.toHaveBeenCalled();
    expect(recordSourceKnowledgeFailureMock).not.toHaveBeenCalled();
  });

  it('skips without ProjectSource membership and never creates Knowledge', async () => {
    getSourceByVideoMock.mockResolvedValueOnce(source);
    hasSourceMembershipMock.mockResolvedValueOnce(false);

    await expect(
      autoIndexTranscript({
        video: source.video!,
        title: source.title,
        url: source.url,
        transcript,
      }),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'source-not-in-project' });

    expect(indexSourceTranscriptMock).not.toHaveBeenCalled();
    expect(recordSourceKnowledgeFailureMock).not.toHaveBeenCalled();
  });

  it('indexes a member Source exactly once through source-owned indexing', async () => {
    getSourceByVideoMock.mockResolvedValue(source);
    hasSourceMembershipMock.mockResolvedValue(true);
    indexSourceTranscriptMock.mockResolvedValueOnce(indexedDocument);

    const result = await autoIndexTranscript({
      video: source.video!,
      title: source.title,
      url: source.url,
      transcript,
    });

    expect(result).toMatchObject({ status: 'indexed', videoKey: 'youtube:auto-index-video' });
    expect(indexSourceTranscriptMock).toHaveBeenCalledOnce();
    expect(indexSourceTranscriptMock).toHaveBeenCalledWith(source, transcript, {
      transcriptVersion: 'version:1',
    });
  });

  it('records failures through the source-owned failure API', async () => {
    getSourceByVideoMock.mockResolvedValue(source);
    hasSourceMembershipMock.mockResolvedValue(true);
    indexSourceTranscriptMock.mockRejectedValueOnce(new Error('index failed'));
    recordSourceKnowledgeFailureMock.mockResolvedValueOnce({ ...indexedDocument, status: 'failed', errorMessage: 'index failed' });

    const result = await autoIndexTranscript({
      video: source.video!,
      title: source.title,
      url: source.url,
      transcript,
    });

    expect(result.status).toBe('failed');
    expect(recordSourceKnowledgeFailureMock).toHaveBeenCalledWith(source, expect.any(Error), 'version:1');
  });
});
