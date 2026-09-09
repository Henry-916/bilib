import { describe, expect, it } from 'vitest';
import {
  shouldPersistConversationOperation,
  type ConversationPersistenceOperation,
} from './useConversations';

const mutationOperations: ConversationPersistenceOperation[] = [
  'CREATE_CONVERSATION',
  'UPDATE_CONVERSATION',
  'DELETE_CONVERSATION',
];

describe('conversation persistence policy', () => {
  it('disables CREATE, UPDATE, and DELETE persistence when history saving is false', () => {
    for (const operation of mutationOperations) {
      expect(shouldPersistConversationOperation(false, operation)).toBe(false);
    }
  });

  it('keeps the durable CREATE, UPDATE, and DELETE path when history saving is true', () => {
    for (const operation of mutationOperations) {
      expect(shouldPersistConversationOperation(true, operation)).toBe(true);
    }
  });

  it('does not persist while the history setting is still unresolved', () => {
    for (const operation of mutationOperations) {
      expect(shouldPersistConversationOperation(null, operation)).toBe(false);
    }
  });
});
