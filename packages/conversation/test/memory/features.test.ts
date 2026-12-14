import { describe, expect, it } from 'vitest';
import {
  createBuiltinMemory,
  createMemoryConversationStorage,
  createMemoryGraphStorage,
} from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.2 memory features', () => {
  it('features match the methods present', () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const plain = createBuiltinMemory(kv);

    expect(plain.features()).toEqual({
      graph: false,
      search: false,
      erase: false,
      export: false,
      conversations: false,
    });
    expect(plain.graph).toBeUndefined();
    expect(plain.forget).toBeUndefined();
    expect(plain.export).toBeUndefined();
    expect(plain.public().search).toBeUndefined();
    expect(plain.putConversation).toBeUndefined();
    expect(plain.recall).toBeUndefined();
    expect(plain.removeConversation).toBeUndefined();

    const withGraph = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });
    expect(withGraph.features()).toEqual({
      graph: true,
      search: true,
      erase: true,
      export: true,
      conversations: false,
    });
    expect(typeof withGraph.graph).toBe('function');
    expect(typeof withGraph.forget).toBe('function');
    expect(typeof withGraph.export).toBe('function');
    expect(typeof withGraph.public().search).toBe('function');
    expect(withGraph.putConversation).toBeUndefined();

    const withConversations = createBuiltinMemory(kv, {
      graph: createMemoryGraphStorage(),
      conversations: createMemoryConversationStorage(),
    });
    expect(withConversations.features()).toEqual({
      graph: true,
      search: true,
      erase: true,
      export: true,
      conversations: true,
    });
    expect(typeof withConversations.putConversation).toBe('function');
    expect(typeof withConversations.recall).toBe('function');
    expect(typeof withConversations.removeConversation).toBe('function');
  });
});
