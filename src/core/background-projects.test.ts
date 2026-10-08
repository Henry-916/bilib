import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Request, Response } from './messaging';
import type { Project, Source } from './domain';
import type { VideoInfo, VideoRef } from './transcript';

const addVideoToProjectMock = vi.fn();
const createProjectWithVideoMock = vi.fn();
const listSourceProjectsByVideoMock = vi.fn();
const listSourceProjectsMock = vi.fn();
const removeSourceFromProjectMock = vi.fn();
const setConversationProjectsMock = vi.fn();
const updateProjectMock = vi.fn();

vi.mock('@/core/storage', () => ({
  clearTranscriptCache: vi.fn(),
  getSettings: vi.fn(),
  loadOriginalTranscript: vi.fn(),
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
    projects: 'projects',
    projectSources: 'projectSources',
    sources: 'sources',
  },
  dbClear: vi.fn(),
}));

vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB: vi.fn(),
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(),
}));

vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase: vi.fn(),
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
  setConversationProjects: (...args: unknown[]) => setConversationProjectsMock(...args),
  updateConversation: vi.fn(),
}));

vi.mock('@/core/repositories/projects', () => ({
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  getProject: vi.fn(),
  listProjects: vi.fn(),
  renameProject: vi.fn(),
  updateProject: (...args: unknown[]) => updateProjectMock(...args),
}));

vi.mock('@/core/repositories/sources', () => ({
  addVideoToProject: (...args: unknown[]) => addVideoToProjectMock(...args),
  createProjectWithVideo: (...args: unknown[]) => createProjectWithVideoMock(...args),
  listSourceProjectsByVideo: (...args: unknown[]) => listSourceProjectsByVideoMock(...args),
  listSourceProjects: (...args: unknown[]) => listSourceProjectsMock(...args),
  removeSourceFromProject: (...args: unknown[]) => removeSourceFromProjectMock(...args),
  listProjectSources: vi.fn(),
  videoSourceCanonicalKey: vi.fn(),
}));

vi.mock('@/capture', () => ({
  capture: vi.fn(),
  clearSniffedPayloads: vi.fn(),
  recordSniffedPayload: vi.fn(),
}));

vi.mock('@/core/auto-index', () => ({
  autoIndexTranscript: vi.fn(),
  clearAutoIndexStatus: vi.fn(),
  getAutoIndexStatus: vi.fn(),
  recordManualIndexSuccess: vi.fn(),
  resetAutoIndexStateForTesting: vi.fn(),
  trackPendingAutoIndex: vi.fn(),
  waitForPendingAutoIndex: vi.fn(),
}));

vi.mock('@/core/sites', () => ({
  dynamicExtraMatches: vi.fn(() => []),
  injectionMatches: vi.fn(() => []),
  SUPPORTED_MATCHES: [],
}));

vi.mock('@/llm/agent', () => ({ runTurn: vi.fn(), summarize: vi.fn() }));
vi.mock('@/llm/history', () => ({ repairHistory: vi.fn(), trimHistory: vi.fn() }));
vi.mock('@/asr/session', () => ({
  handleMediaEvent: vi.fn(),
  handleSlice: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock('@/mcp/client', () => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  status: vi.fn(),
  test: vi.fn(),
}));
vi.mock('@/mcp/oauth', () => ({ CALLBACK_PATH: '/oauth-callback', completeAuthorize: vi.fn() }));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const { handleMessage } = await import('@/entrypoints/background');

const sender = {} as chrome.runtime.MessageSender;

const video: VideoInfo = {
  tid: 'youtube',
  vid: 'video-1',
  url: 'https://www.youtube.com/watch?v=video-1',
  title: 'A complete video',
  durationMs: 123_000,
};

const source: Source = {
  id: 'source-1',
  type: 'video',
  canonicalKey: 'video:youtube:video-1',
  title: video.title,
  url: video.url,
  video: { tid: video.tid, vid: video.vid },
  createdAt: 1,
  updatedAt: 1,
};

const project: Project = {
  id: 'project-1',
  name: 'Project 1',
  createdAt: 1,
  updatedAt: 1,
};

const conversation: Conversation = {
  id: 'conversation-1',
  title: 'Scoped conversation',
  scope: 'video',
  video: { tid: video.tid, vid: video.vid },
  videoKey: 'youtube:video-1',
  createdAt: 1,
  updatedAt: 1,
  status: 'active',
  projectIds: ['project-1', 'project-2'],
};

const conversationsRepo = await import('@/core/repositories/conversations');

describe('background Project/Source message routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requires full VideoInfo for ADD_VIDEO_TO_PROJECT at the static request boundary', () => {
    const incompleteRequest: Request = {
      type: 'ADD_VIDEO_TO_PROJECT',
      projectId: project.id,
      // @ts-expect-error ADD_VIDEO_TO_PROJECT must not accept a VideoRef.
      video: { tid: video.tid, vid: video.vid },
    };

    expect(incompleteRequest.type).toBe('ADD_VIDEO_TO_PROJECT');
  });

  it('routes UPDATE_PROJECT name/description patches without inventing omitted fields', async () => {
    updateProjectMock.mockResolvedValue(project);

    await handleMessage({ type: 'UPDATE_PROJECT', projectId: project.id, name: 'Renamed' }, sender);
    expect(updateProjectMock).toHaveBeenLastCalledWith(project.id, { name: 'Renamed' });

    await handleMessage(
      { type: 'UPDATE_PROJECT', projectId: project.id, name: 'Renamed', description: '' },
      sender,
    );
    expect(updateProjectMock).toHaveBeenLastCalledWith(project.id, { name: 'Renamed', description: '' });

    await handleMessage({ type: 'UPDATE_PROJECT', projectId: project.id, description: 'Only desc' }, sender);
    expect(updateProjectMock).toHaveBeenLastCalledWith(project.id, { description: 'Only desc' });
  });

  it('passes the complete VideoInfo unchanged to the atomic add operation', async () => {
    addVideoToProjectMock.mockResolvedValueOnce(source);

    await expect(
      handleMessage({ type: 'ADD_VIDEO_TO_PROJECT', projectId: project.id, video }, sender),
    ).resolves.toBe(source);

    expect(addVideoToProjectMock).toHaveBeenCalledOnce();
    expect(addVideoToProjectMock).toHaveBeenCalledWith(project.id, video);
    expect(addVideoToProjectMock.mock.calls[0]?.[1]).toBe(video);
  });

  it('routes conversation project scope through the validated atomic mutation', async () => {
    const result = { id: 'conversation-1', projectIds: ['project-1'], title: 'Renamed' };
    setConversationProjectsMock.mockResolvedValueOnce(result);

    await expect(
      handleMessage(
        {
          type: 'UPDATE_CONVERSATION',
          conversationId: 'conversation-1',
          patch: { title: 'Renamed', projectIds: ['project-1'] },
        },
        sender,
      ),
    ).resolves.toBe(result);

    expect(setConversationProjectsMock).toHaveBeenCalledWith('conversation-1', ['project-1'], { title: 'Renamed' });
  });

  it('keeps ordinary conversation metadata updates on the generic update path', async () => {
    const updateConversationMock = vi.mocked(
      (await import('@/core/repositories/conversations')).updateConversation,
    );
    updateConversationMock.mockResolvedValueOnce({ id: 'conversation-1', title: 'Renamed' } as never);

    await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'conversation-1', patch: { title: 'Renamed' } },
      sender,
    );

    expect(updateConversationMock).toHaveBeenCalledWith('conversation-1', { title: 'Renamed' });
    expect(setConversationProjectsMock).not.toHaveBeenCalled();
  });

  it('propagates nonexistent project rejection from the atomic conversation route', async () => {
    const error = new Error('Project not found: missing-project');
    setConversationProjectsMock.mockRejectedValueOnce(error);

    await expect(
      handleMessage(
        {
          type: 'UPDATE_CONVERSATION',
          conversationId: 'conversation-1',
          patch: { projectIds: ['missing-project'] },
        },
        sender,
      ),
    ).rejects.toBe(error);
  });

  it('passes projectIds unchanged through the CREATE_CONVERSATION contract', async () => {
    const createConversationMock = vi.mocked(conversationsRepo.createConversation);
    createConversationMock.mockResolvedValueOnce(conversation);

    const created = (await handleMessage(
      { type: 'CREATE_CONVERSATION', title: conversation.title, projectIds: ['project-1', 'project-2'] },
      sender,
    )) as Conversation;

    expect(createConversationMock).toHaveBeenCalledWith({
      video: undefined,
      title: conversation.title,
      projectIds: ['project-1', 'project-2'],
    });
    expect(created.projectIds).toEqual(['project-1', 'project-2']);
  });

  it('returns projectIds unchanged for each conversation from GET_CONVERSATIONS', async () => {
    const listConversationsMock = vi.mocked(conversationsRepo.listConversations);
    listConversationsMock.mockResolvedValueOnce([conversation]);

    const list = (await handleMessage(
      { type: 'GET_CONVERSATIONS', videoKey: 'youtube:video-1' },
      sender,
    )) as Conversation[];

    expect(listConversationsMock).toHaveBeenCalledWith('youtube:video-1');
    expect(list[0]?.projectIds).toEqual(['project-1', 'project-2']);
  });

  it('reads a single normalized conversation with projectIds through GET_CONVERSATION', async () => {
    const getConversationMock = vi.mocked(conversationsRepo.getConversation);
    getConversationMock.mockResolvedValueOnce(conversation);

    const reply = (await handleMessage(
      { type: 'GET_CONVERSATION', conversationId: 'conversation-1' },
      sender,
    )) as Response<'GET_CONVERSATION'>;

    expect(getConversationMock).toHaveBeenCalledWith('conversation-1');
    if (reply) expect(reply.projectIds).toEqual(['project-1', 'project-2']);
    else throw new Error('expected a conversation reply');
  });

  it('resolves GET_CONVERSATION to null for an unknown conversation', async () => {
    const getConversationMock = vi.mocked(conversationsRepo.getConversation);
    getConversationMock.mockResolvedValueOnce(null);

    await expect(
      handleMessage({ type: 'GET_CONVERSATION', conversationId: 'missing' }, sender),
    ).resolves.toBeNull();
  });

  it('normalizes full VideoInfo for atomic project creation and returns its Project', async () => {
    createProjectWithVideoMock.mockResolvedValueOnce({ project, source });

    await expect(
      handleMessage(
        { type: 'CREATE_PROJECT_WITH_VIDEO', name: ' Project 1 ', description: 'Course', video },
        sender,
      ),
    ).resolves.toBe(project);

    expect(createProjectWithVideoMock).toHaveBeenCalledWith({
      name: ' Project 1 ',
      description: 'Course',
      video: { tid: video.tid, vid: video.vid },
      title: video.title,
      url: video.url,
    });
  });

  it('resolves video memberships through the persisted-source helper', async () => {
    const videoRef: VideoRef = { tid: video.tid, vid: video.vid };
    listSourceProjectsByVideoMock.mockResolvedValueOnce([project]);

    await expect(handleMessage({ type: 'GET_SOURCE_PROJECTS', video: videoRef }, sender)).resolves.toEqual([
      project,
    ]);

    expect(listSourceProjectsByVideoMock).toHaveBeenCalledWith(videoRef);
    expect(listSourceProjectsMock).not.toHaveBeenCalled();
  });

  it('propagates repository failures as rejections for the tagged-error wrapper', async () => {
    const addError = new Error('atomic add failed');
    addVideoToProjectMock.mockRejectedValueOnce(addError);
    await expect(
      handleMessage({ type: 'ADD_VIDEO_TO_PROJECT', projectId: project.id, video }, sender),
    ).rejects.toBe(addError);

    const createError = new Error('atomic create failed');
    createProjectWithVideoMock.mockRejectedValueOnce(createError);
    await expect(
      handleMessage({ type: 'CREATE_PROJECT_WITH_VIDEO', name: project.name, video }, sender),
    ).rejects.toBe(createError);

    const removeError = new Error('remove failed');
    removeSourceFromProjectMock.mockRejectedValueOnce(removeError);
    await expect(
      handleMessage(
        { type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: project.id, sourceId: source.id },
        sender,
      ),
    ).rejects.toBe(removeError);
  });

  it.each([
    ['missing title', { ...video, title: undefined }],
    ['blank title', { ...video, title: '   ' }],
    ['missing URL', { ...video, url: undefined }],
    ['blank URL', { ...video, url: '   ' }],
    ['invalid duration', { ...video, durationMs: Number.NaN }],
  ])('rejects malformed ADD_VIDEO_TO_PROJECT payload (%s) before repository access', async (_label, malformed) => {
    const unsafeMessage = {
      type: 'ADD_VIDEO_TO_PROJECT',
      projectId: project.id,
      video: malformed,
    } as unknown as Request;

    await expect(handleMessage(unsafeMessage, sender)).rejects.toThrow('Invalid or incomplete VideoInfo');
    expect(addVideoToProjectMock).not.toHaveBeenCalled();
  });

  it('rejects malformed CREATE_PROJECT_WITH_VIDEO payload before repository access', async () => {
    const unsafeMessage = {
      type: 'CREATE_PROJECT_WITH_VIDEO',
      name: project.name,
      video: { ...video, url: '' },
    } as unknown as Request;

    await expect(handleMessage(unsafeMessage, sender)).rejects.toThrow('Invalid or incomplete VideoInfo');
    expect(createProjectWithVideoMock).not.toHaveBeenCalled();
  });
});
