// Earlier conversations in an MCP memory server (M6-03): the three tools a server offers to keep and
// search them, and the bundled server's own index. The reference knowledge-graph tools cannot do it:
// `search_nodes` wants every word of the question, and a caller asks in whole sentences.

/** A server that lists all three can search earlier conversations. */
export const CONVERSATION_TOOLS = ['put_conversation', 'search_conversations', 'delete_conversations'] as const;
export type ConversationTool = (typeof CONVERSATION_TOOLS)[number];

/** Whose conversation it is: one contact of one receptionist. */
export interface ConversationOwner {
  scope: string;
  contact: string;
}

/** One conversation as the tools carry it. `text` is returned; `spoken`, the same without the speakers' labels, is searched. */
export interface McpConversation extends ConversationOwner {
  id: string;
  day: string;
  text: string;
  spoken: string;
}

export interface ConversationSearch extends ConversationOwner {
  query: string;
  limit?: number;
  /** The id of a conversation to leave out. */
  exclude?: string;
}

/** What to delete: one conversation, one contact's, or both conditions together. At least one is needed. */
export interface ConversationDelete {
  scope: string;
  contact?: string;
  id?: string;
}

const LIMIT_MAX = 20;

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** One of the first words of the other, for `deliver` and `delivery`; short words must be the same. */
const alike = (a: string, b: string): boolean =>
  a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

/**
 * The contact's conversations that share a word with the question, best first. A word weighs the less the
 * more of them it is in, so "when" and "did" hardly count.
 */
export function searchConversations(
  conversations: readonly McpConversation[],
  search: ConversationSearch,
): Omit<McpConversation, 'spoken'>[] {
  const own = conversations
    .filter((one) => one.scope === search.scope && one.contact === search.contact)
    .map((one) => ({ one, words: [...wordsOf(`${one.day} ${one.spoken}`)] }));
  const weighed = [...wordsOf(search.query)].map((word) => {
    const holds = own.filter(({ words }) => words.some((other) => alike(word, other)));
    return { holds: new Set(holds.map(({ one }) => one)), weight: Math.log(1 + (own.length + 1) / (holds.length + 1)) };
  });
  return own
    .map(({ one }) => ({ one, score: weighed.reduce((sum, w) => sum + (w.holds.has(one) ? w.weight : 0), 0) }))
    .filter(({ one, score }) => score > 0 && one.id !== search.exclude)
    .sort((a, b) => b.score - a.score || b.one.day.localeCompare(a.one.day))
    .slice(0, Math.min(Math.max(0, search.limit ?? 5), LIMIT_MAX))
    .map(({ one: { spoken: _spoken, ...found } }) => found);
}

const texts = (value: unknown, keys: readonly string[]): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  keys.every((key) => typeof (value as Record<string, unknown>)[key] === 'string');

export const isConversation = (value: unknown): value is McpConversation =>
  texts(value, ['scope', 'contact', 'id', 'day', 'text', 'spoken']);

/** What a server answered to a search: only well-formed passages of this owner, whatever it sent. */
export function readPassages(answer: string, owner: ConversationOwner): { id: string; day: string; text: string }[] {
  const parsed: unknown = JSON.parse(answer);
  const passages = (parsed as { passages?: unknown } | null)?.passages;
  if (!Array.isArray(passages)) throw new Error('the MCP memory server answered a search with something else');
  return passages
    .filter(
      (one): one is McpConversation =>
        texts(one, ['scope', 'contact', 'id', 'day', 'text']) &&
        one.scope === owner.scope &&
        one.contact === owner.contact &&
        /^\d{4}-\d{2}-\d{2}$/.test(one.day as string),
    )
    .slice(0, LIMIT_MAX);
}
