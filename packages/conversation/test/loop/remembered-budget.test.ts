// M6.03: Given a full card (4,000 chars), full earlier conversations (8,000 chars) and full public
// answers (2,000 chars), when a conversation goes 30 turns, it is not ended by the cost limit and
// no answer is dropped for a memory.
import { describe, expect, it } from 'vitest';
import {
  CONTEXT_HOOK_MAX_CHARS,
  createConversation,
  createRulesProvider,
  firstNumberLimits,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
  MEMORY_PART_MAX_CHARS,
  memoryPart,
  REMEMBERED_MAX_CHARS,
  systemNotice,
} from '../../src/index.js';

describe('M6.03 rememberedContext budget and 30-turn cost limit', () => {
  it('runs 30 turns with full card, full remembered context, and full public answers without hitting cost limit or dropping answers', async () => {
    const requests: LlmRequest<unknown>[] = [];
    const llm: LlmAdapter = {
      id: 'llm.budget-test',
      async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
        requests.push(request as LlmRequest<unknown>);
        const turnIndex = requests.length;
        // Realistic token estimate: ~1 token per 4 chars of input + history, and 80 output tokens per turn.
        const contextChars = request.input.context.reduce(
          (sum, part) => sum + (part.type === 'text' ? part.text.length : 0),
          0,
        );
        const historyChars = request.history.reduce((sum, msg) => sum + msg.text.length, 0);
        const inputTokens = Math.ceil((request.input.rules.text.length + contextChars + historyChars) / 4);
        const outputTokens = 80;
        return {
          value: { say: `Reply number ${turnIndex}.`, action: null } as unknown as T,
          usage: { inputTokens, outputTokens },
          finishReason: 'stop',
          model: 'budget-test-1',
        };
      },
    };

    const contact = { contactId: 'contact-budget-1', assurance: 'carrier_attested' as const };
    const cardBody = 'C'.repeat(MEMORY_PART_MAX_CHARS - 6); // "card: " + body = 4,000 chars
    const earlierConv = 'E'.repeat(5_000);
    const passage1 = 'P'.repeat(3_000); // 5000 + 3000 = 8000 (fits REMEMBERED_MAX_CHARS)
    const overflowPassage = 'X'.repeat(500); // exceeds 8000 -> dropped first
    const publicAnswer = 'A'.repeat(CONTEXT_HOOK_MAX_CHARS); // full 2,000-char public answer

    let now = 1_000;
    const conversation = await createConversation(
      {
        rules: createRulesProvider({ shipped: 'Be concise and helpful.' }).rules(),
        limits: firstNumberLimits,
        llm,
        guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
        clock: { now: () => now },
        allowedTargets: [],
        memory: {
          async get(key) {
            return key === 'card' ? cardBody : undefined;
          },
        },
        memoryKeys: ['card'],
        rememberedContext: async () => [
          memoryPart(earlierConv),
          memoryPart(passage1),
          memoryPart(overflowPassage),
        ],
        context: async () => [systemNotice(publicAnswer)],
        scriptedLines: { apology: 'Sorry?', limit: 'Goodbye.', refusal: 'No.', handoff: 'Message.' },
      },
      { sessionId: 'sess-budget', contact },
    );

    for (let i = 1; i <= 30; i++) {
      now += 1_000;
      const turn = {
        sessionId: 'sess-budget',
        contact,
        modality: 'text' as const,
        parts: [{ type: 'text' as const, text: `Caller turn ${i} asking about details.`, origin: 'party' as const }],
      };
      for await (const _event of conversation.handler(turn, new AbortController().signal)) {
        // drain
      }
      expect(conversation.outcome()).toBeUndefined();
    }

    expect(requests.length).toBe(30);
    expect(conversation.state().counters.costUnits).toBeLessThanOrEqual(firstNumberLimits.maxCostUnits);

    // Check first turn's context parts: card is intact (4,000 chars), earlierConv + passage1 kept,
    // overflowPassage dropped, and full publicAnswer kept!
    const firstContext = requests[0]?.input.context ?? [];
    const texts = firstContext.filter((p) => p.type === 'text').map((p) => p.text);
    expect(texts).toContain(`card: ${cardBody}`);
    expect(texts).toContain(earlierConv);
    expect(texts).toContain(passage1);
    expect(texts).not.toContain(overflowPassage);
    expect(texts).toContain(publicAnswer);
    expect(MEMORY_PART_MAX_CHARS).toBe(4000);
    expect(REMEMBERED_MAX_CHARS).toBe(8000);
  });
});
