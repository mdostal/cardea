// Shared set-up for the card tests (M6-02): the receptionist `studio` on its real file and built-in
// memory, calls written as the call host writes them, and a model that answers each card update from a
// list. Placeholder names and the fictional number range only.
import type { ContactRef, LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { CARD_KEY, type CallerCard, type CardChange, type CardKind, readCard } from '../../src/calls/card.js';
import { type CardQueue, type CardQueueDeps, createCardQueue } from '../../src/calls/card-queue.js';
import { LAST_CALL_KEY } from '../../src/calls/memory-writer.js';
import { type CallFacts, recordCall } from '../../src/calls/sqlite-store.js';
import { callWithMessage, facts } from '../calls-store/fixtures.js';
import { PHONE, type Rig, rig } from '../data-handling/support.js';

export const change = (
  op: CardChange['op'],
  kind: CardKind,
  name: string,
  value = '',
  more: Partial<CardChange> = {},
): CardChange => ({ op, line: 0, kind, name, value, by: 'the caller', on: '', ...more });

type Answer = readonly CardChange[] | Error | ((req: LlmRequest<unknown>) => Promise<readonly CardChange[]>);

/** Answers the updates in order; a model that is asked more often than expected fails the test. */
export function cardModel(answers: Answer[]): LlmAdapter & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.cards',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const answer = answers[requests.length];
      requests.push(req as LlmRequest<unknown>);
      if (answer === undefined) throw new Error('the model was asked more often than expected');
      if (answer instanceof Error) throw answer;
      const changes = typeof answer === 'function' ? await answer(req as LlmRequest<unknown>) : answer;
      return { value: { changes } as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'm' };
    },
  };
}

export interface ACall {
  endedAt: string;
  said: string;
  phone?: string;
  assurance?: ContactRef['assurance'];
  facts?: Partial<CallFacts>;
}

export interface CardRig extends Rig {
  contact(phone?: string, assurance?: ContactRef['assurance']): ContactRef;
  /** Writes one finished call and its `last_call` note, as the end of a call does. */
  ended(n: number, call: ACall): Promise<string>;
  queue(llm: LlmAdapter, more?: Partial<CardQueueDeps>): CardQueue;
  card(phone?: string): Promise<CallerCard | undefined>;
  state(callId: string): Promise<{ state: string; attempts: number } | undefined>;
  warnings: string[];
}

export async function cardRig(): Promise<CardRig> {
  const r = await rig();
  const warnings: string[] = [];
  const contact = (phone = PHONE, assurance: ContactRef['assurance'] = 'carrier_attested'): ContactRef => ({
    contactId: r.contactId(phone),
    assurance,
  });
  return {
    ...r,
    warnings,
    contact,
    async ended(n, call) {
      const who = contact(call.phone, call.assurance);
      const { message: _message, ...bare } = callWithMessage(n);
      await recordCall(r.store, {
        ...bare,
        contactId: who.contactId,
        callerAssurance: who.assurance,
        endedAt: call.endedAt,
        facts: facts({
          turns: [
            { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
            { idx: 1, role: 'party', text: call.said },
          ],
          ...call.facts,
        }),
      });
      if (who.assurance !== 'claimed') {
        const note = { callId: bare.callId, endedAt: call.endedAt, outcome: 'ended', summary: call.said };
        await r.memory.put(LAST_CALL_KEY, note, { contact: who, provenance: 'summary' });
      }
      return bare.callId;
    },
    queue: (llm, more = {}) =>
      createCardQueue({
        store: r.store,
        receptionistId: r.store.receptionistId,
        memory: r.memory,
        llm: async () => llm,
        warn: (error, message) =>
          warnings.push(`${message}: ${error instanceof Error ? error.message : String(error)}`),
        ...more,
      }),
    card: async (phone) => readCard(await r.memory.get(CARD_KEY, { contact: contact(phone) })),
    state: (callId) =>
      r.store.get<{ state: string; attempts: number }>('select state, attempts from card_updates where call_id = ?', [
        callId,
      ]),
  };
}
