import { dbTransaction, STORES } from '../db';
import type { Project, ProjectSource, Source } from '../domain';
import type { VideoRef } from '../transcript';
import type { MessageReference } from '../references';
import { isEffectiveMembership, isUsableMembershipId } from './memberships';
import { getConversationMessageTexts, normalizeConversationProjectIds } from './conversations';
import { searchKnowledge } from './knowledge';

export const WORKSPACE_SEARCH_LIMIT_PER_KIND = 20;

/**
 * Maximum number of most recent active conversations whose message bodies are
 * scanned for full-text search in ⌘K. This bounds memory and I/O overhead to
 * O(N) rather than performing an unbounded scan across the entire message history.
 * Conversations beyond this limit are still searched by title.
 */
export const WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT = 50;

export interface WorkspaceSearchProjectRef {
  id: string;
  name: string;
}

export interface WorkspaceSearchProjectHit {
  id: string;
  name: string;
  description?: string;
  updatedAt: number;
}

export interface WorkspaceSearchSourceHit {
  id: string;
  title: string;
  url: string;
  video?: VideoRef;
  /** Every Project the Source is currently an effective member of. */
  projects: WorkspaceSearchProjectRef[];
}

export interface WorkspaceSearchConversationHit {
  id: string;
  title: string;
  updatedAt: number;
  /** Scope Projects that still exist. */
  projects: WorkspaceSearchProjectRef[];
  /** Optional matching snippet from message body, if the hit matched via message content. */
  snippet?: string;
}

export interface WorkspaceSearchKnowledgeHit {
  chunkId: string;
  sourceId: string;
  sourceTitle: string;
  content: string;
  fromMs: number;
  toMs: number;
  score: number;
  /** Effective Projects through which this chunk is retrievable. */
  projects: WorkspaceSearchProjectRef[];
  reference: MessageReference;
}

export interface WorkspaceSearchResults {
  projects: WorkspaceSearchProjectHit[];
  sources: WorkspaceSearchSourceHit[];
  conversations: WorkspaceSearchConversationHit[];
  knowledge: WorkspaceSearchKnowledgeHit[];
}

interface MembershipSnapshot {
  projectsById: Map<string, Project>;
  /** Effective Project ids per Source, only for usable Sources. */
  sourceProjectIds: Map<string, string[]>;
  sourcesById: Map<string, Source>;
  conversations: unknown[];
}

/** Lower-cased, whitespace-separated terms; every term must appear. */
export function workspaceSearchTerms(query: string): string[] {
  return query
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

function matchesAll(terms: readonly string[], ...fields: Array<string | undefined>): boolean {
  const haystack = fields
    .filter((field): field is string => typeof field === 'string')
    .join('\n')
    .normalize('NFKC')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function extractSnippet(terms: readonly string[], texts: readonly string[]): string | undefined {
  if (texts.length === 0 || terms.length === 0) return undefined;

  let bestText = texts.find((text) => {
    const lower = text.normalize('NFKC').toLowerCase();
    return terms.every((term) => lower.includes(term));
  });

  if (!bestText) {
    bestText = texts.find((text) => {
      const lower = text.normalize('NFKC').toLowerCase();
      return terms.some((term) => lower.includes(term));
    });
  }

  if (!bestText) return undefined;

  const trimmed = bestText.trim();
  if (trimmed.length <= 120) return trimmed;

  const lower = trimmed.normalize('NFKC').toLowerCase();
  let firstIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (firstIndex === -1 || idx < firstIndex)) {
      firstIndex = idx;
    }
  }

  if (firstIndex === -1) return trimmed.slice(0, 120) + '...';
  const start = Math.max(0, firstIndex - 30);
  const end = Math.min(trimmed.length, firstIndex + 90);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < trimmed.length ? '...' : '';
  return prefix + trimmed.slice(start, end).trim() + suffix;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isUsableProject(value: unknown): value is Project {
  if (!value || typeof value !== 'object') return false;
  const project = value as Partial<Project>;
  return isNonEmptyString(project.id) && isNonEmptyString(project.name) && Number.isFinite(project.updatedAt);
}

function isUsableSource(value: unknown): value is Source {
  if (!value || typeof value !== 'object') return false;
  const source = value as Partial<Source>;
  if (!isNonEmptyString(source.id) || source.type !== 'video' || !isNonEmptyString(source.title)) return false;
  if (!source.video || !isNonEmptyString(source.video.vid)) return false;
  return source.canonicalKey === `video:${source.video.tid}:${source.video.vid}`;
}

function readMembershipSnapshot(): Promise<MembershipSnapshot> {
  return dbTransaction<MembershipSnapshot>(
    [STORES.projects, STORES.sources, STORES.projectSources, STORES.conversations],
    'readonly',
    (transaction, complete, fail) => {
      const requests = [
        transaction.objectStore(STORES.projects).getAll(),
        transaction.objectStore(STORES.sources).getAll(),
        transaction.objectStore(STORES.projectSources).getAll(),
        transaction.objectStore(STORES.conversations).getAll(),
      ];
      let remaining = requests.length;
      let failed = false;
      const finish = (): void => {
        remaining -= 1;
        if (remaining !== 0 || failed) return;
        const [projectRows, sourceRows, membershipRows, conversationRows] = requests.map(
          (request) => (request.result as unknown[]) ?? [],
        );
        const projectsById = new Map<string, Project>();
        for (const row of projectRows!) if (isUsableProject(row)) projectsById.set(row.id, row);
        const sourcesById = new Map<string, Source>();
        for (const row of sourceRows!) if (isUsableSource(row)) sourcesById.set(row.id, row);
        const sourceProjectIds = new Map<string, string[]>();
        for (const row of membershipRows!) {
          if (!isEffectiveMembership(row, sourcesById, projectsById)) continue;
          const membership = row as ProjectSource;
          const ids = sourceProjectIds.get(membership.sourceId) ?? [];
          if (!ids.includes(membership.projectId)) ids.push(membership.projectId);
          sourceProjectIds.set(membership.sourceId, ids);
        }
        complete({ projectsById, sourceProjectIds, sourcesById, conversations: conversationRows! });
      };
      for (const request of requests) {
        request.onsuccess = finish;
        request.onerror = () => {
          if (failed) return;
          failed = true;
          fail(request.error ?? new Error('Unable to read workspace search records'));
        };
      }
    },
  );
}

function projectRefs(ids: readonly string[], projectsById: Map<string, Project>): WorkspaceSearchProjectRef[] {
  return ids
    .map((id) => projectsById.get(id))
    .filter((project): project is Project => Boolean(project))
    .map((project) => ({ id: project.id, name: project.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * Read-only search across the Workspace.
 *
 * - Projects: name and description.
 * - Sources: title and video id, only while the Source has at least one
 *   effective membership; a shared Source appears once with all its Projects.
 * - Conversations: title OR message body for recent active conversations
 *   (up to WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT); deleted conversations never appear.
 * - Knowledge: the existing scoped lexical retrieval, with the scope set to
 *   every Project that currently exists. There is no unscoped path: a chunk is
 *   returned only when its Source is an effective member of a live Project,
 *   and each hit is re-checked against the same membership snapshot used for
 *   the other sections, so a Project or membership removed between the two
 *   reads cannot surface.
 */
export async function searchWorkspace(
  query: string,
  limitPerKind = WORKSPACE_SEARCH_LIMIT_PER_KIND,
): Promise<WorkspaceSearchResults> {
  const empty: WorkspaceSearchResults = { projects: [], sources: [], conversations: [], knowledge: [] };
  const terms = workspaceSearchTerms(query);
  if (terms.length === 0) return empty;
  const limit = Math.max(1, Math.floor(limitPerKind));

  const preliminary = await readMembershipSnapshot();
  const scopeProjectIds = [...preliminary.projectsById.keys()];
  const knowledgeHits = scopeProjectIds.length > 0
    ? await searchKnowledge(query, { projectIds: scopeProjectIds }, limit)
    : [];
  // Re-read after the Knowledge query so every section reflects the newest
  // memberships, and Knowledge is intersected with them.
  const snapshot = await readMembershipSnapshot();
  const { projectsById, sourceProjectIds, sourcesById } = snapshot;

  const projects = [...projectsById.values()]
    .filter((project) => matchesAll(terms, project.name, project.description))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit)
    .map((project) => ({
      id: project.id,
      name: project.name,
      ...(project.description ? { description: project.description } : {}),
      updatedAt: project.updatedAt,
    }));

  const sources: WorkspaceSearchSourceHit[] = [];
  for (const [sourceId, ids] of sourceProjectIds) {
    const source = sourcesById.get(sourceId);
    if (!source || ids.length === 0) continue;
    if (!matchesAll(terms, source.title, source.video?.vid)) continue;
    sources.push({
      id: source.id,
      title: source.title,
      url: source.url,
      ...(source.video ? { video: { tid: source.video.tid, vid: source.video.vid } } : {}),
      projects: projectRefs(ids, projectsById),
    });
  }
  sources.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));

  type CandidateConversation = {
    id: string;
    title: string;
    updatedAt: number;
    projectIds: unknown;
  };

  const activeCandidates: CandidateConversation[] = [];
  for (const row of snapshot.conversations) {
    if (!row || typeof row !== 'object') continue;
    const conversation = row as { id?: unknown; title?: unknown; status?: unknown; updatedAt?: unknown; projectIds?: unknown; draft?: unknown };
    if (!isUsableMembershipId(conversation.id) || conversation.status === 'deleted' || conversation.draft === true) continue;
    if (typeof conversation.title !== 'string') continue;
    activeCandidates.push({
      id: conversation.id,
      title: conversation.title,
      updatedAt: typeof conversation.updatedAt === 'number' ? conversation.updatedAt : 0,
      projectIds: conversation.projectIds,
    });
  }
  activeCandidates.sort((a, b) => b.updatedAt - a.updatedAt);

  // Performance bound: to prevent reading unbounded message history into memory,
  // we scan message bodies for at most the recent WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT
  // active conversations. Active conversations whose titles already match all terms skip
  // message reads entirely.
  const recentCandidates = activeCandidates.slice(0, WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT);
  const candidateIdsForMessageScan = recentCandidates
    .filter((c) => !matchesAll(terms, c.title))
    .map((c) => c.id);

  const messageTextsByConvId = candidateIdsForMessageScan.length > 0
    ? await getConversationMessageTexts(candidateIdsForMessageScan)
    : new Map<string, string[]>();

  const conversations: WorkspaceSearchConversationHit[] = [];
  for (const candidate of activeCandidates) {
    const titleMatched = matchesAll(terms, candidate.title);
    if (titleMatched) {
      conversations.push({
        id: candidate.id,
        title: candidate.title,
        updatedAt: candidate.updatedAt,
        projects: projectRefs(normalizeConversationProjectIds(candidate.projectIds), projectsById),
      });
      continue;
    }

    const messageTexts = messageTextsByConvId.get(candidate.id);
    if (messageTexts && messageTexts.length > 0 && matchesAll(terms, candidate.title, ...messageTexts)) {
      conversations.push({
        id: candidate.id,
        title: candidate.title,
        updatedAt: candidate.updatedAt,
        projects: projectRefs(normalizeConversationProjectIds(candidate.projectIds), projectsById),
        snippet: extractSnippet(terms, messageTexts),
      });
    }
  }
  conversations.sort((a, b) => b.updatedAt - a.updatedAt);

  const knowledge: WorkspaceSearchKnowledgeHit[] = [];
  for (const hit of knowledgeHits) {
    const current = sourceProjectIds.get(hit.source.id) ?? [];
    const liveIds = hit.projectIds.filter((id) => current.includes(id) && projectsById.has(id));
    if (liveIds.length === 0 || !sourcesById.has(hit.source.id)) continue;
    const reference: MessageReference = { ...hit.reference };
    // Attribute a single Project only when exactly one is still live.
    if (liveIds.length === 1) reference.projectId = liveIds[0]!;
    else delete reference.projectId;
    knowledge.push({
      chunkId: hit.chunk.id,
      sourceId: hit.source.id,
      sourceTitle: hit.source.title,
      content: hit.chunk.content,
      fromMs: hit.chunk.fromMs,
      toMs: hit.chunk.toMs,
      score: hit.score,
      projects: projectRefs(liveIds, projectsById),
      reference,
    });
  }

  return { projects, sources: sources.slice(0, limit), conversations: conversations.slice(0, limit), knowledge };
}
