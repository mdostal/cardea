// Two calls that ended for no reason. A caller who goes quiet is asked whether they are still there, and only then,
// with words, does the call end (PANT-4143). Whatever a caller answers to "your name?" is the name: it is used, kept
// as said, and the next question follows (PANT-4142). Through the real host, engine and phone channel.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { speechMs } from '../../../src/adapters/voice-runtime/carrier-speech/speech-time.js';
import { QUIET_CHECK_MS, QUIET_END_MS, QUIET_GOODBYE, QUIET_NOBODY, STILL_THERE } from '../../../src/channels/host.js';
import { scriptedLlm } from '../../../src/channels/scripted.js';
import { baseConfig } from '../../screening/fixtures.js';
import { settle } from '../../support/fake-relay.js';
import { type PhoneRig, type PhoneRigOptions, phoneRig } from './helpers.js';

const reply = (say: string, facts: Record<string, string> = {}): TurnDecision => ({ say, action: null, facts });
const ASK_NAME = 'Thank you for calling. May I have your name?';

async function onCall(model: TurnDecision[], opts: PhoneRigOptions = {}) {
  const rig = phoneRig({ llm: scriptedLlm(model), ...opts });
  const call = await rig.carrier.call();
  const relay = await call.connect();
  return { rig, call, relay };
}

/** Lets the line being spoken end, and then `ms` of quiet pass. */
async function quiet(rig: PhoneRig, line: string, ms: number) {
  rig.time.elapse(speechMs(line) + ms);
  await settle();
}

describe('a caller who goes quiet', () => {
  it('is asked once, with the open question, then told why the call ends, and the message is kept', async () => {
    const { rig, call, relay } = await onCall([reply(ASK_NAME)]);
    await call.say('I need a new shop sign');
    await quiet(rig, ASK_NAME, QUIET_CHECK_MS - 1500);
    expect(relay.spoken()).toEqual([ASK_NAME]);
    await quiet(rig, '', 3000);
    const check = `${STILL_THERE} May I have your name?`;
    expect(relay.spoken()).toEqual([ASK_NAME, check]);
    await quiet(rig, check, QUIET_END_MS - 3000);
    expect(relay.isOpen()).toBe(true);
    await quiet(rig, '', 5000);
    expect(relay.spoken()).toEqual([ASK_NAME, check, QUIET_GOODBYE]);
    expect(relay.isOpen()).toBe(false);
    await rig.stop();
    expect(rig.outcomes[0]).toMatchObject({ outcome: { kind: 'message_taken' } });
  });

  it('who never said a word hears why, without a message being promised', async () => {
    const { rig, relay } = await onCall([]);
    await quiet(rig, rig.config.greeting, QUIET_CHECK_MS + 1500);
    expect(relay.spoken()).toHaveLength(1);
    expect(relay.spoken()[0]).toContain(STILL_THERE);
    await quiet(rig, relay.spoken()[0] ?? '', QUIET_END_MS + 2500);
    expect(relay.spoken().at(-1)).toBe(QUIET_NOBODY);
    expect(relay.isOpen()).toBe(false);
    await rig.stop();
  });

  it('who comes back is answered, and gets the full time again', async () => {
    const { rig, call, relay } = await onCall([reply(ASK_NAME), reply('Thanks, Robin. What is it about?')]);
    await call.say('I need a new shop sign');
    await quiet(rig, ASK_NAME, QUIET_CHECK_MS + 1500);
    await quiet(rig, relay.spoken().at(-1) ?? '', QUIET_END_MS - 3000);
    await call.say('Sorry, I am Robin');
    expect(relay.spoken().at(-1)).toBe('Thanks, Robin. What is it about?');
    await quiet(rig, 'Thanks, Robin. What is it about?', QUIET_CHECK_MS + 1500);
    expect(relay.spoken().at(-1)).toBe(`${STILL_THERE} What is it about?`);
    expect(relay.isOpen()).toBe(true);
    await rig.stop();
  });

  it('is not left while something can still be heard on the line', async () => {
    const { rig, relay } = await onCall([]);
    await quiet(rig, rig.config.greeting, QUIET_CHECK_MS + 1500);
    const asked = relay.spoken().length;
    for (let i = 0; i < 40; i++) {
      relay.raw(JSON.stringify({ type: 'sound' }));
      await quiet(rig, '', 1000);
    }
    expect(relay.isOpen()).toBe(true);
    expect(relay.spoken()).toHaveLength(asked);
    await quiet(rig, '', QUIET_END_MS + 2500);
    expect(relay.spoken().at(-1)).toBe(QUIET_NOBODY);
    await rig.stop();
  });

  it('who asks for a moment gets one', async () => {
    const { rig, call, relay } = await onCall([reply('Of course, take your time. What is your name?')]);
    await call.say('Hold on a second, please');
    await quiet(rig, 'Of course, take your time. What is your name?', QUIET_CHECK_MS + 8000);
    expect(relay.spoken()).toHaveLength(1);
    await rig.stop();
  });
});

const NAMES: [said: string, name: string][] = [
  ['Dude, bro, man.', 'Dude Bro Man'],
  ['Montana.', 'Montana'],
  ['Sonny', 'Sonny'],
  ["It's Sunshine.", 'Sunshine'],
  ['Stormy.', 'Stormy'],
  ['My name is Moonlight', 'Moonlight'],
  ['Shari Moon', 'Shari Moon'],
  ['Bo', 'Bo'],
  ['Austin Ford.', 'Austin Ford'],
  ['Uh, Mercedes from Example Signs', 'Mercedes'],
];

describe('the answer to the name question', () => {
  it.each(NAMES)('"%s" is the name, also when the model takes it for small talk', async (said, name) => {
    const forward: TurnDecision = {
      say: 'One moment, I will put you through.',
      action: { type: 'forward', targetId: baseConfig().forwardTargets[0]?.id ?? '' },
      facts: { company: 'Example Signs', topic: 'a shop sign', reason: 'a shop sign', purpose: 'a shop sign' },
    };
    const { rig, call, relay } = await onCall([reply(ASK_NAME), reply('Ha, I hear you!'), forward]);
    await call.say('Hello, I would like to speak to somebody about a sign');
    await call.say(said);
    const answer = relay.spoken().at(-1) ?? '';
    expect(answer).toMatch(new RegExp(`^Thanks, ${name}\\. .+\\?$`));
    expect(answer).not.toContain('Ha,');
    await call.say('I am with Example Signs and it is about a shop sign');
    expect(relay.handoff()).toMatchObject({ kind: 'forward' });
    await rig.stop();
  });

  it('that could not be heard is asked for once more, in those words', async () => {
    const { rig, call, relay } = await onCall([reply(ASK_NAME), reply('Okay.')]);
    await call.say('Hello, I would like to speak to somebody about a sign');
    await call.say('Um.');
    expect(relay.spoken().at(-1)).toBe('Okay. Could you repeat your name?');
    await rig.stop();
  });

  it('never ends the call, even when the model wants to', async () => {
    const end: TurnDecision = { say: 'Goodbye then.', action: { type: 'end', reason: 'no_fit' }, facts: {} };
    const { rig, call, relay } = await onCall([reply(ASK_NAME), end]);
    await call.say('Hello, I would like to speak to somebody about a sign');
    await call.say('Dude, bro, man.');
    expect(relay.isOpen()).toBe(true);
    expect(relay.spoken().at(-1)).toMatch(/^Thanks, Dude Bro Man\. .+\?$/);
    await rig.stop();
  });
});
