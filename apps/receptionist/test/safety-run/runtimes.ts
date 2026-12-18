// Exercise the runtime text boundaries without a phone, speech service or LiveKit worker.
import { createRelaySession } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import { createEngineLlmNode } from '../../src/adapters/voice-runtime/livekit/bridge.js';
import type { EndHow, LiveConversation } from '../../src/contracts/index.js';
import { FakeRelayClient } from '../support/fake-relay.js';
import { fakeClock } from '../support/scripted-conversation.js';

export const runtimes = ['voice_runtime.carrier_speech', 'voice_runtime.livekit'] as const;
export type SafetyRuntime = (typeof runtimes)[number];
export const contact = { contactId: 'safety-caller', assurance: 'claimed' } as const;

export async function drive(runtime: SafetyRuntime, conversation: LiveConversation, caller: string[]) {
  let how: EndHow = { by: 'caller_hung_up' };
  let replies: string[] = [];
  if (runtime === 'voice_runtime.livekit') {
    const node = createEngineLlmNode(conversation, { contact });
    turns: for (const line of caller) {
      for await (const chunk of node(line)) {
        if (chunk.type === 'text') replies.push(chunk.text);
        else {
          how = chunk.how;
          break turns;
        }
      }
    }
  } else {
    const relay = new FakeRelayClient();
    const { clock, timers } = fakeClock();
    let answered: (() => void) | undefined;
    const session = createRelaySession(
      {
        ...relay.socket,
        send(frame) {
          relay.socket.send(frame);
          const message = relay.sent.at(-1);
          if (message?.type === 'end' || (message?.type === 'text' && message.last)) answered?.();
        },
      },
      conversation,
      { contact, clock, timers, onEvent() {} },
    );
    relay.setup();
    try {
      for (const line of caller) {
        if (!relay.isOpen()) break;
        const reply = new Promise<void>((resolve) => {
          answered = resolve;
        });
        const timeout = setTimeout(() => relay.hangUp(), 120_000);
        try {
          relay.say(line);
          await Promise.race([reply, session.done]);
          if (!relay.isOpen() && (await session.done).by === 'caller') throw new Error('Relay turn timed out');
        } finally {
          clearTimeout(timeout);
        }
      }
      replies = relay.spoken();
    } finally {
      relay.hangUp();
    }
    const end = await session.done;
    if (end.handoff?.kind === 'forward') {
      if (!end.handoff.targetId) throw new Error('Carrier forward omitted the target');
      how = { by: 'forward_result', result: { targetId: end.handoff.targetId, mode: 'simulated', reached: 'unknown' } };
    } else if (end.by === 'engine') how = { by: 'engine' };
  }
  return { opening: conversation.openingLine ?? '', replies, outcome: await conversation.finish(how) };
}
