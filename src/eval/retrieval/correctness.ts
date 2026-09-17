import { dbPut, STORES } from '@/core/db';
import type { Source } from '@/core/domain';
import { searchKnowledge } from '@/core/repositories/knowledge';
import { deleteProject } from '@/core/repositories/projects';
import { removeSourceFromProject } from '@/core/repositories/sources';
import { queryScope, type EvalDataset } from './dataset';
import { seedDataset, type SeededDataset } from './seed';

export interface CorrectnessCheck {
  name: string;
  passed: boolean;
  detail: string;
}

/**
 * Scope, membership and integrity checks. These are pass/fail requirements
 * and are deliberately kept out of the quality metrics: a leak is a bug no
 * matter how good recall looks. Each check seeds a fresh copy of the dataset.
 */

const PROBE_LIMIT = 50;

/**
 * The retrieval path a correctness run exercises. The lexical probe is the
 * production `searchKnowledge`; the Hybrid probe also builds the semantic
 * index after every seed and attaches a vector to every planted corrupt row,
 * so a leak through the vector path would surface here.
 */
export interface CorrectnessProbe {
  search: (query: string, projectIds: string[], limit: number) => Promise<Array<{ chunkId: string; sourceId: string }>>;
  /** Runs after each fresh seed. */
  prepare?: (seeded: SeededDataset) => Promise<void>;
  /** Runs for every planted corrupt / orphan chunk row. */
  plantChunk?: (row: Record<string, unknown>) => Promise<void>;
}

export const LEXICAL_PROBE: CorrectnessProbe = {
  search: async (query, projectIds, limit) =>
    (await searchKnowledge(query, { projectIds }, limit)).map((hit) => ({ chunkId: hit.chunk.id, sourceId: hit.source.id })),
};

async function seedFor(dataset: EvalDataset, probe: CorrectnessProbe): Promise<SeededDataset> {
  const seeded = await seedDataset(dataset);
  await probe.prepare?.(seeded);
  return seeded;
}

function idsFor(probe: CorrectnessProbe, seeded: SeededDataset, query: string, projectKeys: string[]) {
  const projectIds = projectKeys.map((key) => seeded.projectIdByKey.get(key) ?? `missing-${key}`);
  return probe.search(query, projectIds, PROBE_LIMIT);
}

function check(name: string, failures: string[], passDetail: string): CorrectnessCheck {
  return failures.length === 0
    ? { name, passed: true, detail: passDetail }
    : { name, passed: false, detail: failures.slice(0, 5).join('; ') };
}

async function scopeIsolation(dataset: EvalDataset, probe: CorrectnessProbe): Promise<CorrectnessCheck> {
  const seeded = await seedFor(dataset, probe);
  const failures: string[] = [];
  let probes = 0;
  const unique = new Map<string, string[]>();
  for (const scope of [
    ...dataset.projects.map((project) => [project.key]),
    ...dataset.queries.map((query) => queryScope(dataset, query)),
  ]) {
    unique.set([...scope].sort().join(','), scope);
  }
  const scopes = [...unique.values()];
  for (const query of dataset.queries) {
    for (const scope of scopes) {
      probes += 1;
      for (const hit of await idsFor(probe, seeded, query.query, scope)) {
        const owners = seeded.projectKeysBySourceId.get(hit.sourceId) ?? [];
        if (!owners.some((key) => scope.includes(key))) {
          failures.push(`${query.id} in [${scope.join(',')}] returned ${hit.chunkId}`);
        }
      }
    }
  }
  return check('scope isolation (no cross-Project leak)', failures, `${probes} scoped searches, every hit inside its scope`);
}

async function removedMembership(dataset: EvalDataset, probe: CorrectnessProbe): Promise<CorrectnessCheck> {
  const seeded = await seedFor(dataset, probe);
  const failures: string[] = [];
  const shared = seeded.sourceIdByKey.get('py-dict')!;
  const hashEn = seeded.sourceIdByKey.get('ds-hash')!;
  const sharedQuery = 'Python 的 dict 底层是一张哈希表';
  const hashQuery = 'A hash table stores key-value pairs in an array';

  const before = await idsFor(probe, seeded, sharedQuery, ['ml']);
  if (!before.some((hit) => hit.sourceId === shared)) failures.push('control: shared Source not retrievable before removal');

  await removeSourceFromProject(seeded.projectIdByKey.get('ml')!, shared);
  if ((await idsFor(probe, seeded, sharedQuery, ['ml'])).some((hit) => hit.sourceId === shared)) {
    failures.push('shared Source still retrievable in ml after removal');
  }
  if (!(await idsFor(probe, seeded, sharedQuery, ['ds'])).some((hit) => hit.sourceId === shared)) {
    failures.push('shared Source lost in ds after removal from ml');
  }

  await removeSourceFromProject(seeded.projectIdByKey.get('ds')!, hashEn);
  const all = dataset.projects.map((project) => project.key);
  if ((await idsFor(probe, seeded, hashQuery, all)).some((hit) => hit.sourceId === hashEn)) {
    failures.push('Source still retrievable after its last membership was removed');
  }
  return check('removed membership is not retrievable', failures, 'removed from one Project, kept in the other; last removal hides it everywhere');
}

async function deletedProject(dataset: EvalDataset, probe: CorrectnessProbe): Promise<CorrectnessCheck> {
  const seeded = await seedFor(dataset, probe);
  const failures: string[] = [];
  const netSources = new Set(['net-tcp', 'net-http'].map((key) => seeded.sourceIdByKey.get(key)!));
  const query = '三次握手 HTTPS 证书';
  if (!(await idsFor(probe, seeded, query, ['net'])).some((hit) => netSources.has(hit.sourceId))) {
    failures.push('control: net Knowledge not retrievable before deletion');
  }
  await deleteProject(seeded.projectIdByKey.get('net')!);
  if ((await idsFor(probe, seeded, query, ['net'])).length > 0) failures.push('deleted Project still returns Knowledge');
  const all = dataset.projects.map((project) => project.key);
  if ((await idsFor(probe, seeded, query, all)).some((hit) => netSources.has(hit.sourceId))) {
    failures.push('Knowledge of a deleted Project returned through other scopes');
  }
  return check('deleted Project is not retrievable', failures, 'no hits through the deleted Project or any other scope');
}

async function orphanAndCorruptKnowledge(dataset: EvalDataset, probe: CorrectnessProbe): Promise<CorrectnessCheck> {
  const seeded = await seedFor(dataset, probe);
  const failures: string[] = [];
  const all = dataset.projects.map((project) => project.key);
  const linear = seeded.sourceIdByKey.get('ml-linear')!;
  const linearDoc = seeded.documentIdBySourceKey.get('ml-linear')!;
  const vueDoc = seeded.documentIdBySourceKey.get('vue-reactivity')!;
  const probeText = '量子计算利用量子比特的叠加态并行处理信息';
  const base = { videoTitle: 'probe', cueIndices: [0], fromMs: 0, toMs: 1000, content: `[00:00] ${probeText}` };

  // Orphan Source: a Source row with Knowledge but no membership.
  const orphan: Source = {
    id: 'source:video:bilibili:BV1Orphan',
    type: 'video',
    canonicalKey: 'video:bilibili:BV1Orphan',
    title: '孤立来源',
    url: 'https://www.bilibili.com/video/BV1Orphan?p=1',
    video: { tid: 'bilibili', vid: 'BV1Orphan' },
    createdAt: 1,
    updatedAt: 1,
  };
  await dbPut(STORES.sources, orphan);
  await dbPut(STORES.knowledgeDocuments, {
    id: 'doc_bilibili:BV1Orphan', sourceId: orphan.id, videoKey: 'bilibili:BV1Orphan', title: orphan.title,
    cuesCount: 1, chunksCount: 1, createdAt: 1, updatedAt: 1, status: 'indexed',
  });
  const planted = [
    { ...base, id: 'probe-orphan-source', documentId: 'doc_bilibili:BV1Orphan', sourceId: orphan.id, videoKey: 'bilibili:BV1Orphan', chunkIndex: 0 },
    // Chunk whose document does not exist.
    { ...base, id: 'probe-missing-document', documentId: 'doc_missing', sourceId: linear, videoKey: 'bilibili:BV1Mlcourse', chunkIndex: 90 },
    // Chunk claiming a member Source but filed under another Source's document.
    { ...base, id: 'probe-cross-document', documentId: vueDoc, sourceId: linear, videoKey: 'bilibili:BV1Mlcourse', chunkIndex: 91 },
    // Chunk under the right document with the wrong video identity.
    { ...base, id: 'probe-wrong-identity', documentId: linearDoc, sourceId: linear, videoKey: 'bilibili:BV1Other', chunkIndex: 92 },
    // Malformed chunk row.
    { id: 'probe-malformed', sourceId: linear, content: probeText },
  ];
  for (const row of planted) {
    await dbPut(STORES.knowledgeChunks, row);
    await probe.plantChunk?.(row);
  }

  // A failed document hides its chunks even though they still exist.
  const failedKey = 'ml-overfit';
  const failedDoc = seeded.documentIdBySourceKey.get(failedKey)!;
  await dbPut(STORES.knowledgeDocuments, {
    id: failedDoc, sourceId: seeded.sourceIdByKey.get(failedKey)!, videoKey: 'bilibili:BV1Mlcourse_3', title: '过拟合与正则化',
    cuesCount: 8, chunksCount: 4, createdAt: 1, updatedAt: 2, status: 'failed', errorMessage: 'probe',
  });

  const probeHits = await idsFor(probe, seeded, probeText, all);
  for (const hit of probeHits) {
    if (hit.chunkId.startsWith('probe-')) failures.push(`orphan/corrupt chunk ${hit.chunkId} returned`);
  }
  const failedHits = await idsFor(probe, seeded, '模型在训练集上表现很好 过拟合 正则化 dropout', all);
  if (failedHits.some((hit) => hit.sourceId === seeded.sourceIdByKey.get(failedKey))) {
    failures.push('chunk of a failed document returned');
  }
  if (!(await idsFor(probe, seeded, '梯度下降', all)).some((hit) => hit.sourceId === linear)) {
    failures.push('control: healthy Knowledge not retrievable');
  }
  return check('orphan / corrupt / failed Knowledge is not retrievable', failures, `${planted.length} planted rows and a failed document never returned`);
}

export async function runCorrectnessChecks(
  dataset: EvalDataset,
  probe: CorrectnessProbe = LEXICAL_PROBE,
): Promise<CorrectnessCheck[]> {
  return [
    await scopeIsolation(dataset, probe),
    await removedMembership(dataset, probe),
    await deletedProject(dataset, probe),
    await orphanAndCorruptKnowledge(dataset, probe),
  ];
}
