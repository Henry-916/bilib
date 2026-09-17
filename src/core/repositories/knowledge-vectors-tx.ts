/**
 * Transaction helper shared by the Source/Project removal paths: when a
 * Source's Knowledge is deleted, its semantic vectors go in the same
 * transaction. Kept dependency-free so those repositories need not import
 * the whole Knowledge module.
 */
export function deleteVectorsForSourceInTransaction(
  vectors: IDBObjectStore,
  sourceId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = vectors.index('by_sourceId').openCursor(sourceId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete();
        return;
      }
      cursor.delete();
      cursor.continue();
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to remove source knowledge vectors'));
}
