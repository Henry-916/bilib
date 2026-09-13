import type { ProjectSource } from '../domain';

export type CanonicalMembershipTuple = Pick<ProjectSource, 'id' | 'projectId' | 'sourceId'>;

export type MembershipTransactionStores = {
  projects: IDBObjectStore;
  sources: IDBObjectStore;
  memberships: IDBObjectStore;
};

export type EffectiveMembershipOptions = {
  deleteInvalid?: boolean;
  removedProjectId?: string;
};

export function isUsableMembershipId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Validates the durable tuple identity without consulting IndexedDB. */
export function isCanonicalMembershipTuple(value: unknown): value is CanonicalMembershipTuple {
  if (!value || typeof value !== 'object') return false;
  const membership = value as Partial<CanonicalMembershipTuple>;
  return (
    isUsableMembershipId(membership.id) &&
    isUsableMembershipId(membership.projectId) &&
    isUsableMembershipId(membership.sourceId) &&
    membership.id === `${membership.projectId}:${membership.sourceId}`
  );
}

/** Validates every non-reference condition for an effective membership row. */
export function isCanonicalMembership(value: unknown): value is ProjectSource {
  return isCanonicalMembershipTuple(value) && Number.isFinite((value as Partial<ProjectSource>).addedAt);
}

/** Validates a membership tuple, its timestamp, and its durable references. */
export function isEffectiveMembership(
  value: unknown,
  sources: ReadonlyMap<string, unknown>,
  projects: ReadonlyMap<string, unknown>,
): value is ProjectSource {
  if (!isCanonicalMembership(value)) return false;
  return sources.has(value.sourceId) && projects.has(value.projectId);
}

/**
 * Checks effective memberships using the source index. When requested, rows
 * that cannot be effective are removed as part of the same transaction.
 */
export function inspectEffectiveSourceMembershipsInTransaction(
  stores: MembershipTransactionStores,
  sourceId: string,
  options: EffectiveMembershipOptions,
  done: (hasEffectiveMembership: boolean) => void,
  fail: (error: unknown) => void,
): void {
  if (!isUsableMembershipId(sourceId)) {
    done(false);
    return;
  }

  const sourceRequest = stores.sources.get(sourceId);
  sourceRequest.onsuccess = () => {
    const sourceExists = Boolean(sourceRequest.result);
    let hasEffectiveMembership = false;
    const request = stores.memberships.index('by_sourceId').openCursor(sourceId);
    request.onsuccess = () => {
      try {
        const cursor = request.result;
        if (!cursor) {
          done(hasEffectiveMembership);
          return;
        }

        const membership = cursor.value as unknown;
        const belongsToRemovedProject =
          options.removedProjectId !== undefined &&
          isRecord(membership) &&
          membership.projectId === options.removedProjectId;
        if (!sourceExists || belongsToRemovedProject || !isCanonicalMembership(membership)) {
          if (options.deleteInvalid) cursor.delete();
          cursor.continue();
          return;
        }

        const projectId = (membership as ProjectSource).projectId;
        const projectRequest = stores.projects.get(projectId);
        projectRequest.onsuccess = () => {
          try {
            if (projectRequest.result) {
              hasEffectiveMembership = true;
            } else if (options.deleteInvalid) {
              cursor.delete();
            }
            cursor.continue();
          } catch (error) {
            fail(error);
          }
        };
        projectRequest.onerror = () =>
          fail(projectRequest.error ?? new Error('Unable to inspect project membership'));
      } catch (error) {
        fail(error);
      }
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to inspect source memberships'));
  };
  sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect source'));
}

/** Deletes all rows for a project through its indexed membership view. */
export function deleteProjectMembershipsInTransaction(
  memberships: IDBObjectStore,
  projectId: string,
  done: (sourceIds: string[]) => void,
  fail: (error: unknown) => void,
): void {
  const sourceIds = new Set<string>();
  const request = memberships.index('by_projectId').openCursor(projectId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        done([...sourceIds]);
        return;
      }
      const membership = cursor.value as unknown;
      if (isRecord(membership) && isUsableMembershipId(membership.sourceId)) {
        sourceIds.add(membership.sourceId);
      }
      cursor.delete();
      cursor.continue();
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to delete project memberships'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
