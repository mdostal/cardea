// A call from a given contact through the real host, engine, guard and monitor, against a scripted model
// and a memory. The console channel only knows callers nobody vouches for, so tests of what is remembered
// drive the host themselves. Invented text only.
import { type ContactRef, firstNumberLimits, type ReplyEvent } from '@cardea/conversation';
import type { MemoryCapability } from '../../src/calls/memory-seam.js';
import { createConversationHost, type HostMode } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { partyTurn, recordingSink } from '../calls/support.js';
import { baseConfig } from '../screening/fixtures.js';
import type { CompromisedModel } from './compromised-model.js';
import { runTurn } from './record-events.js';

export interface VouchedCall {
  openingLine: string;
  /** What the receptionist said after its opening line. */
  replies: string[];
  /** The memory items of each model call. */
  items: string[][];
}

const spoken = (events: readonly ReplyEvent[]): string =>
  events
    .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');

export async function vouchedCall(
  contact: ContactRef,
  memory: MemoryCapability,
  model: CompromisedModel,
  caller: readonly string[],
  opts: { mentionFirst?: boolean; mode?: HostMode } = {},
): Promise<VouchedCall> {
  const clock = { now: () => Date.parse('2026-01-02T03:04:05.000Z') };
  const config = baseConfig();
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  let next = 0;
  const host = createConversationHost({
    loadConfig: async () => config,
    llm: async () => model,
    memory,
    ...(opts.mentionFirst === undefined ? {} : { mentionFirst: async () => opts.mentionFirst === true }),
    clock,
    newId: () => `vouched-${++next}`,
    outcomeSink: recordingSink(),
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
  });
  const live = await host.begin({ channelSessionRef: 'line-1', contact, ...(opts.mode ? { mode: opts.mode } : {}) });
  const replies: string[] = [];
  for (const line of caller) {
    replies.push(spoken(await runTurn(live.handler, partyTurn(live.sessionId, contact, line))));
  }
  await live.finish({ by: 'caller_hung_up' });
  return {
    openingLine: live.openingLine,
    replies,
    items: model.requests.map((req) =>
      req.input.context.flatMap((part) => (part.origin === 'memory' && part.type === 'text' ? [part.text] : [])),
    ),
  };
}
