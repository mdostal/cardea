// The silence limit on a phone call counts silence only (PANT-2406): not the time a line takes to
// speak, and not the time the caller takes to finish a sentence. Through the real host and engine,
// so a call the host does not pass on is caught here.
import { firstNumberLimits, type HistoryMessage, type LlmAdapter, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { speechMs } from '../../../src/adapters/voice-runtime/carrier-speech/speech-time.js';
import { QUIET_CHECK_MS, QUIET_END_MS, QUIET_NOBODY, STILL_THERE } from '../../../src/channels/host.js';
import { scriptedLlm } from '../../../src/channels/scripted.js';
import { settle } from '../../support/fake-relay.js';
import { type PhoneRig, phoneRig } from './helpers.js';

const LIMIT = firstNumberLimits.maxSilenceMs;
const LONG_REPLY = `${'We can look at that for you and come back with a date that suits. '.repeat(4)}What is it about?`;

/** What the carrier reports while the caller is mid-sentence. */
const UNFINISHED = 'my old address was';

const reply = (say: string): TurnDecision => ({ say, action: null, facts: {} });

async function answered(rig: PhoneRig) {
  const call = await rig.carrier.call();
  const relay = await call.connect();
  return { call, relay };
}

/** Nobody says anything: they are asked whether they are there, and then the call ends (PANT-4143). */
async function untilItEnds(rig: PhoneRig, relay: { isOpen(): boolean; spoken(): string[] }) {
  rig.time.elapse(QUIET_CHECK_MS + 1500);
  await settle();
  expect(relay.isOpen()).toBe(true);
  expect(relay.spoken().at(-1)).toContain(STILL_THERE);
  rig.time.elapse(speechMs(relay.spoken().at(-1) ?? '') + QUIET_END_MS + 1500);
  await settle();
  expect(relay.isOpen()).toBe(false);
}

/** The caller talks for `ms`: the carrier reports the unfinished sentence about once a second. */
async function talks(rig: PhoneRig, relay: { say(text: string, opts?: { last?: boolean }): void }, ms: number) {
  for (let at = 0; at < ms; at += 1000) {
    relay.say(UNFINISHED, { last: false });
    await settle();
    rig.time.elapse(1000);
  }
}

describe('the silence limit on a phone call', () => {
  it('does not cut the greeting or a caller who is still talking', async () => {
    const rig = phoneRig({ llm: scriptedLlm([reply('Thank you. Who are you with?')]) });
    const { call, relay } = await answered(rig);
    rig.time.elapse(speechMs(rig.config.greeting));
    await talks(rig, relay, 3 * LIMIT);
    expect(relay.isOpen()).toBe(true);
    expect(relay.spoken()).toEqual([]); // Unfinished speech starts no turn.

    await call.say('I need a new shop sign');
    expect(relay.spoken()).toEqual(['Thank you. Who are you with?']);
    await call.hangUp();
    await rig.stop();
    // Nor is it kept or logged: the caller took it back, or the carrier misheard it.
    expect(rig.outcomes).toHaveLength(1);
    expect(JSON.stringify([rig.outcomes, rig.warnings])).not.toContain(UNFINISHED);
  });

  it('counts from the end of a long reply, not from when its text was sent', async () => {
    expect(LONG_REPLY.length).toBeLessThanOrEqual(firstNumberLimits.maxOutputCharsPerTurn);
    expect(speechMs(LONG_REPLY)).toBeGreaterThan(LIMIT);
    const rig = phoneRig({ llm: scriptedLlm([reply(LONG_REPLY)]) });
    const { call, relay } = await answered(rig);
    await call.say('Can you help me with a sign?');
    expect(relay.spoken()).toEqual([LONG_REPLY]);

    rig.time.elapse(speechMs(LONG_REPLY) + QUIET_CHECK_MS - 1000);
    await settle();
    expect(relay.spoken()).toHaveLength(1);
    await untilItEnds(rig, relay);
    await rig.stop();
  });

  it('still ends a call where nobody speaks, with words', async () => {
    const rig = phoneRig();
    const { relay } = await answered(rig);
    rig.time.elapse(speechMs(rig.config.greeting) + QUIET_CHECK_MS - 1000);
    await settle();
    expect(relay.spoken()).toEqual([]);
    await untilItEnds(rig, relay);
    expect(relay.spoken()).toEqual([expect.stringContaining(STILL_THERE), QUIET_NOBODY]);
    await rig.stop();
  });

  it('still ends a call where somebody never stops talking, at the duration limit', async () => {
    const rig = phoneRig();
    const { relay } = await answered(rig);
    await talks(rig, relay, firstNumberLimits.maxDurationMs - 2000);
    expect(relay.isOpen()).toBe(true);
    await talks(rig, relay, 5000);
    expect(relay.isOpen()).toBe(false);
    await rig.stop();
  });

  it('counts from the interruption when the caller talks over a reply', async () => {
    const rig = phoneRig({ llm: scriptedLlm([reply(LONG_REPLY)]) });
    const { call, relay } = await answered(rig);
    await call.say('Can you help me with a sign?');
    rig.time.elapse(2000);
    relay.interrupt('We can look at that');
    await settle();
    await untilItEnds(rig, relay);
    await rig.stop();
  });
});

describe('a caller who talks over a reply', () => {
  it('is answered by a model that knows only what they heard', async () => {
    const seen: (readonly HistoryMessage[])[] = [];
    const script = scriptedLlm([reply(LONG_REPLY), reply('Sure.')]);
    const llm: LlmAdapter = {
      id: script.id,
      generate: (req) => {
        seen.push(structuredClone(req.history));
        return script.generate(req);
      },
    };
    const rig = phoneRig({ llm });
    const { call, relay } = await answered(rig);
    await call.say('Can you help me with a sign?');
    relay.interrupt('We can look at that');
    await call.say('Wait, when?');
    expect(seen[1]?.filter((message) => message.role === 'assistant').map((message) => message.text)).toEqual([
      'We can look at that',
    ]);
    await rig.stop();
  });

  it('asks the carrier for unfinished speech', async () => {
    const rig = phoneRig();
    const { call } = await answered(rig);
    expect(call.relayNode?.attrs.partialPrompts).toBe('true');
    await rig.stop();
  });
});
