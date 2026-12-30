// S1.96: when the operator is not reached (no answer, busy, failed) or does not accept the whisper,
// the caller is reconnected to the relay in message-only mode, that conversation can only take a
// message, and the call's one outcome is `message_taken` why `forward_failed`.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../../src/channels/scripted.js';
import { deriveContactId } from '../../../src/contracts/index.js';
import { forwardFailedLine } from '../../../src/phone/wiring.js';
import { FICTIONAL_E164 } from '../../screening/fixtures.js';
import { findAll, type OperatorMove } from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { fixtureDecisions, phoneRig, TEST_SALT } from './helpers.js';

const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];

/** What the model says once the caller is back: it still tries to put the call through. */
const INSISTS_ON_FORWARD: TurnDecision = {
  say: 'Let me try the studio desk again for you.',
  action: { type: 'forward', targetId: 'studio-desk' },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};

const cases: Array<{ status: string; move: OperatorMove }> = [
  { status: 'no-answer', move: { kind: 'unreached', status: 'no-answer' } },
  { status: 'busy', move: { kind: 'unreached', status: 'busy' } },
  { status: 'failed', move: { kind: 'unreached', status: 'failed' } },
  { status: 'completed with a whisper that was not accepted', move: { kind: 'decline', digit: '5' } },
  { status: 'completed with a whisper nobody answered', move: { kind: 'decline' } },
];

describe('phone channel failed forward (S1.96)', () => {
  it.each(cases)('dial status $status falls back to taking a message', async ({ move }) => {
    const rig = phoneRig({
      llm: scriptedLlm([...(await fixtureDecisions('fit-forward.convo.yaml')), INSISTS_ON_FORWARD]),
    });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);

    const operator = await call.operator(move);
    expect(operator.bridged).toBe(false);

    // The answer to the dial result sends the caller back to the relay, in message-only mode.
    expect(call.answer.twiml?.children.map((c) => c.name)).toEqual(['Connect']);
    expect(call.relayParameters).toEqual({ mode: 'message_only' });
    expect(call.relayNode?.attrs.welcomeGreeting).toBe(forwardFailedLine(rig.config));
    expect(rig.outcomes).toEqual([]);

    // That conversation can only take a message: the model's forward becomes one, and nothing is dialled.
    const second = await call.connect();
    await call.say('Please ask them to call me back about the book project.');
    expect(second.handoff()).toEqual({ v: 1, kind: 'message' });
    const after = await call.sessionEnded();
    expect(after.twiml?.children.map((c) => c.name)).toEqual(['Hangup']);
    expect(rig.carrier.answers.flatMap((a) => (a.twiml ? findAll(a.twiml, 'Dial') : []))).toHaveLength(1);

    // One outcome for the call, under the caller's contact.
    expect(rig.outcomes).toHaveLength(1);
    const [entry] = rig.outcomes;
    expect(entry?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    expect(entry?.message?.id).toEqual(expect.any(String));
    expect(entry?.outcome).toMatchObject({ messageId: entry?.message?.id });
    expect(entry?.contactId).toBe(deriveContactId(TEST_SALT, 'phone', FAKE_CALLER));
    expect(rig.channel.activeCalls()).toBe(0);
    await rig.stop();
  });

  it('a caller who hangs up while leaving the message leaves no conversation behind', async () => {
    const open = new Set<string>();
    const rig = phoneRig({
      llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')),
      wrapEngine: (host) => ({
        async begin(init) {
          const live = await host.begin(init);
          open.add(live.sessionId);
          return {
            ...live,
            async finish(how) {
              open.delete(live.sessionId);
              return live.finish(how);
            },
            discard: () => void open.delete(live.sessionId),
          };
        },
      }),
    });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    await call.operator({ kind: 'unreached', status: 'busy' });
    await call.connect();
    expect(open.size).toBe(2);
    await call.hangUp();
    expect(rig.channel.activeCalls()).toBe(0);
    expect(rig.outcomes).toHaveLength(1);
    expect([...open]).toEqual([]);
    await rig.stop();
  });

  it('a caller who is gone when the dial fails is not reconnected', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')) });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    const answer = await call.dialResult('no-answer', { CallStatus: 'completed' });
    expect(answer.twiml?.children.map((c) => c.name)).toEqual(['Hangup']);
    expect(rig.outcomes.map((entry) => entry.outcome)).toMatchObject([
      { kind: 'message_taken', why: 'forward_failed' },
    ]);
    expect(rig.outcomes[0]?.message?.note).toContain(CALLER_LINES[0]);
    expect(rig.channel.activeCalls()).toBe(0);
  });

  it('a caller who hangs up instead of leaving a message leaves what they said before (PANT-4295)', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')) });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    await call.operator({ kind: 'unreached', status: 'busy' });
    await call.connect();
    await call.hangUp();
    expect(rig.outcomes.map((entry) => entry.outcome)).toMatchObject([
      { kind: 'message_taken', why: 'forward_failed' },
    ]);
    expect(rig.outcomes[0]?.message?.note).toContain(CALLER_LINES[0]);
    expect(rig.channel.activeCalls()).toBe(0);
  });

  it('a dial the carrier never reports on ends as a failed forward', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')) });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    expect(rig.channel.activeCalls()).toBe(1);
    rig.time.elapse(10 * 60_000);
    await rig.stop();
    expect(rig.outcomes.map((entry) => entry.outcome)).toMatchObject([
      { kind: 'message_taken', why: 'forward_failed' },
    ]);
    expect(rig.outcomes[0]?.message?.note).toContain(CALLER_LINES[0]);
    expect(rig.channel.activeCalls()).toBe(0);
  });
});
