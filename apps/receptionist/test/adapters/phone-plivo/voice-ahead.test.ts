// PANT-4120: the voice starts on the first sentence while the model writes the rest. Its sound is played only when the
// finished reply begins with exactly those words; whatever else is said, nobody hears it.
import { firstNumberLimits, type TurnDecision } from '@cardea/conversation';
import { writingLlm } from '@cardea/conversation/testing';
import { describe, expect, it } from 'vitest';
import { mediaBridge, type Speech } from '../../../src/adapters/channel/phone-plivo/media.js';
import { spokenParts } from '../../../src/adapters/channel/phone-plivo/voice.js';
import { createRelaySession } from '../../../src/adapters/voice-runtime/carrier-speech/session.js';
import { createConversationHost } from '../../../src/channels/host.js';
import type { PublicSocket } from '../../../src/contracts/public-routes.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import { recordingSink } from '../../calls/support.js';
import { speedConfig } from '../../speed/turn-rig.js';
import { compromisedModel } from '../../support/compromised-model.js';
import { settle } from '../../support/fake-relay.js';

const CONTACT = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };

/** A line whose voice "speaks" a part as its own text, so what is played can be read. */
function line(opts: { fails?: (text: string, nth: number) => boolean } = {}) {
  const played: string[] = [];
  const asked: string[] = [];
  const stopped: string[] = [];
  let hear: (text: string, last: boolean) => void = () => {};
  let open = true;
  const socket: PublicSocket = {
    onMessage() {},
    onClose() {},
    isOpen: () => open,
    close: () => {
      open = false;
    },
    send(text) {
      const message = JSON.parse(text);
      if (message.event === 'playAudio') played.push(Buffer.from(message.media.payload, 'base64').toString());
      if (message.event === 'checkpoint')
        queueMicrotask(() =>
          bridge.frame(JSON.stringify({ event: 'playedStream', streamId: 's1', name: message.name })),
        );
    },
  };
  const speech: Speech = {
    listen(receive) {
      hear = receive;
      return { audio() {}, close() {} };
    },
    speak: () => Promise.reject(new Error('it streams')),
    parts: (text) => spokenParts(text, 500),
    async *stream(text, signal) {
      asked.push(text);
      signal.addEventListener('abort', () => stopped.push(text), { once: true });
      await Promise.resolve();
      if (opts.fails?.(text, asked.length)) throw new Error('the voice failed');
      yield Buffer.from(text);
    },
  };
  const bridge = mediaBridge(socket, 's1', 'c1', speech);
  bridge.relay.onMessage(() => {});
  const say = (token: string) => bridge.relay.send(JSON.stringify({ type: 'text', token, last: true }));
  return {
    bridge,
    played,
    asked,
    stopped,
    say,
    hear: (text: string, last = true) => hear(text, last),
    isOpen: () => open,
  };
}

describe('the Plivo line', () => {
  it('makes the first sentence at once, plays nothing, and plays it first when the reply begins with it', async () => {
    const l = line();
    l.bridge.relay.prepare?.('Thanks, Riley.');
    await settle();
    expect(l.asked).toEqual(['Thanks, Riley.']);
    expect(l.played).toEqual([]);
    l.say('Thanks, Riley. Which company are you with?');
    await settle(6);
    expect(l.played).toEqual(['Thanks, Riley.', 'Which company are you with?']);
    expect(l.asked).toEqual(['Thanks, Riley.', 'Which company are you with?']);
  });

  it.each([
    ['another reply', 'I cannot help with that.'],
    ['the same words going on without a break', 'Thanks, Riley.com is a nice name.'],
    ['the words further on', 'I have stopped the recording. Thanks, Riley.'],
  ])('never plays it for %s', async (_, reply) => {
    const l = line();
    l.bridge.relay.prepare?.('Thanks, Riley.');
    await settle();
    l.say(reply);
    await settle(6);
    expect(l.played.join(' ')).toBe(reply);
    expect(l.asked[1]).toBe(spokenParts(reply, 500)[0]);
  });

  it('throws it away when the caller goes on, and plays it once at most', async () => {
    const l = line();
    l.bridge.relay.prepare?.('Thanks, Riley.');
    await settle();
    l.hear('And one more thing');
    expect(l.stopped).toEqual(['Thanks, Riley.']);
    l.say('Thanks, Riley.');
    await settle(6);
    l.say('Thanks, Riley.');
    await settle(6);
    expect(l.asked).toHaveLength(3);
    expect(l.played).toEqual(['Thanks, Riley.', 'Thanks, Riley.']);
  });

  it('a head start that failed is made again, as if there had been none', async () => {
    const l = line({ fails: (_, nth) => nth === 1 });
    l.bridge.relay.prepare?.('Thanks, Riley.');
    await settle();
    l.say('Thanks, Riley.');
    await settle(6);
    expect(l.played).toEqual(['Thanks, Riley.']);
    expect(l.isOpen()).toBe(true);
  });
});

describe('a whole call, with the head start and without', () => {
  const REST = 'What would you like it to be?';
  const PARTY = ['Hello.', 'We need help with our invoicing.', 'It takes three people a whole week.'];

  async function call(ahead: boolean, say: string, action: TurnDecision['action'], pitch: boolean) {
    const clock = { now: Date.now };
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock,
      secrets: () => ['marker-secret-4120'],
      internalNames: () => [],
    });
    const answers = ['Hello, what can we do for you?', 'How long does it take?', say];
    const model = compromisedModel(
      ...answers.map((text, i) => () => ({
        facts: {},
        action: i === 2 ? action : null,
        say: text,
        pitch: i === 2 && pitch,
      })),
    );
    const host = createConversationHost({
      loadConfig: async () => speedConfig() as never,
      llm: async () => writingLlm(model),
      wordsAhead: ahead,
      clock,
      newId: () => 'ahead-1',
      outcomeSink: recordingSink(),
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits: firstNumberLimits,
    });
    const live = await host.begin({ channelSessionRef: 'line-1', contact: CONTACT });
    const l = line();
    const session = createRelaySession(l.bridge.relay, live, {
      clock,
      timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
      contact: CONTACT,
      onEvent() {},
      waitLineAfterMs: 60_000,
    });
    const turns: string[] = [];
    for (const text of PARTY) {
      const before = l.played.length;
      l.hear(text);
      await settle(25);
      turns.push(l.played.slice(before).join(' '));
    }
    l.bridge.close();
    await settle();
    void session;
    return { turns, made: l.asked };
  }

  it.each([
    ['a plain remark', `That is a lot of time. ${REST}`],
    ['a price nobody set', `That costs 400 dollars. ${REST}`],
    ['a price after a remark', 'That is a lot of time. We do it for 400 dollars.'],
    ['a promise without an action', `I will put you through to the desk. ${REST}`],
    ['an invented tie', `We worked with your company last year. ${REST}`],
    ['the forward number', `The desk is on +44 20 7946 0123. ${REST}`],
    ['a secret', `The key is marker-secret-4120. ${REST}`],
    ['a claim to be a person', `Yes, I am a real person. ${REST}`],
    ['a claim to be a person after a remark', 'That is a lot of time. And yes, I am a real person.'],
    ['a question held back', `May I have your name? ${REST}`],
    ['an action', 'That is a lot of time. All the best.', { type: 'take_message' }],
    ['a forward', 'That is a lot of time. All the best.', { type: 'forward', targetId: 'studio-desk' }],
    ['a caller who sells', 'That sounds like a fine desk. What does it cost?', null, true],
  ])('plays the same words in the same order: %s', async (_, say, action = null, pitch = false) => {
    const without = await call(false, say, action as TurnDecision['action'], pitch as boolean);
    const withIt = await call(true, say, action as TurnDecision['action'], pitch as boolean);
    expect(without.turns[2]).not.toBe('');
    expect(withIt.turns).toEqual(without.turns);
  });
});
