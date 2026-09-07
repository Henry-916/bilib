import { describe, expect, it } from 'vitest';
import { isWriteTool } from './write-heuristic';

describe('isWriteTool', () => {
  it('treats a plain read verb as a read', () => {
    for (const name of ['notion-get-page', 'list_databases', 'searchPages', 'fetch']) {
      expect(isWriteTool(name)).toBe(false);
    }
  });

  it('treats a plain write verb as a write', () => {
    for (const name of ['create_page', 'notion-delete-block', 'uploadFile', 'run_command']) {
      expect(isWriteTool(name)).toBe(true);
    }
  });

  it('splits camelCase before lowercasing', () => {
    // The other order collapses this to "deletefile", which matches no verb
    // at all and reads as safe.
    expect(isWriteTool('deleteFile')).toBe(true);
  });

  it('reads a write verb used as a noun after a read verb as a read', () => {
    expect(isWriteTool('notion-get-comments')).toBe(false);
    expect(isWriteTool('get_commit')).toBe(false);
    expect(isWriteTool('list_comment')).toBe(false);
  });

  it('takes the write verb when it comes first', () => {
    expect(isWriteTool('notion-create-comment')).toBe(true);
    expect(isWriteTool('create_or_get_page')).toBe(true);
  });

  it('takes a conjunction as proof the compound writes', () => {
    expect(isWriteTool('find_or_create_row')).toBe(true);
    expect(isWriteTool('search_and_replace')).toBe(true);
  });

  it('never lets a word that cannot be a noun read as safe', () => {
    // Same shape as get_commit, but `replace` is only ever the action.
    expect(isWriteTool('search_replace')).toBe(true);
    expect(isWriteTool('find_delete')).toBe(true);
  });

  it('honours destructiveHint even when the name looks harmless', () => {
    expect(isWriteTool('purge_workspace')).toBe(false);
    expect(isWriteTool('purge_workspace', { destructiveHint: true })).toBe(true);
  });

  it('ignores readOnlyHint, which a server can claim about anything', () => {
    expect(isWriteTool('delete_page', { readOnlyHint: true })).toBe(true);
  });

  it('leaves a bare query unclassified rather than masking a write', () => {
    // `query` is deliberately not a read verb: it takes arbitrary SQL.
    expect(isWriteTool('query')).toBe(false);
    expect(isWriteTool('query_update')).toBe(true);
  });
});
