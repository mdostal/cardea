// J3.85: an outcome of forward on a way in that cannot ring anybody. The operator is asked to join and the
// meeting waits for them; if nobody comes, a message is taken on the same media. One record says which.

import { afterEach, describe, expect, it } from 'vitest';
import type { TextMeetingMedia } from '../../src/contracts/meeting.js';
import {
  meetingForwardFailedLine,
  meetingLeavingLine,
  meetingOperatorAskedLine,
} from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, fitCaller, messageTaken } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ASKED = meetingOperatorAskedLine('Example Studio');
const LEAVING = meetingLeavingLine('Example Studio');

/** A meeting whose screening has just ended in a forward: the operator was asked to join. */
async function waiting(listen?: TextMeetingMedia['listen']): Promise<BehaviourHome> {
  const { caller, decisions } = await fitCaller();
  const home = await behaviourHome({
    settings: { 'meetings.operator_wait_seconds': '120', 'meetings.stance': 'screen' },
    decisions: [...decisions, messageTaken('Thank you, I will pass that on.')],
  });
  h = home;
  if (listen) {
    const join = home.link.join.bind(home.link);
    home.link.join = async (request) => {
      const result = await join(request);
      if (result.state === 'joined' && result.media.kind === 'text') result.media.listen = listen;
      return result;
    };
  }
  await home.arrive();
  for (const line of caller) await home.say(line);
  expect(home.spoken().at(-1)).toBe(ASKED);
  return home;
}

describe('bringing the operator in by link (J3.85)', () => {
  it('brings the operator in or takes a message', async () => {
    const came = await waiting();
    await came.pass(MINUTE);
    expect(came.link.leaveCalls).toEqual([]);
    expect((await came.leave(true)).body.data).toMatchObject({ state: 'ended' });
    expect(await came.over()).toEqual(['ended', 'handed_over']);
    expect(came.spoken().at(-1)).toBe(LEAVING);
    expect((await came.record()).call).toMatchObject({
      leave_reason: 'handed_over',
      outcome: { kind: 'forwarded', reached: 'yes' },
    });
    expect(came.published().filter(([state]) => state === 'operator_asked')).toHaveLength(1);

    // The next one: nobody comes.
    const { caller, decisions } = await fitCaller();
    came.script([...decisions, messageTaken('Thank you, I will pass that on.')]);
    await came.inviteAgain({ uid: 'event-0002@example.com' });
    await came.arrive();
    const before = came.events.length;
    for (const line of caller) await came.say(line);
    expect(came.spoken().at(-1)).toBe(ASKED);
    // People may talk while they wait; nothing of it is answered and nothing counts as the message.
    expect(await came.say('Do you think they will come?')).toEqual([]);
    const asked = came.modelRequests().length;
    await came.pass(2 * MINUTE);
    expect(came.spoken().at(-1)).toBe(meetingForwardFailedLine('Example Studio'));
    expect(came.modelRequests()).toHaveLength(asked);
    expect(came.link.joinCalls).toBe(2);
    expect(came.link.media).toHaveLength(2);

    expect(await came.say('Please say that the proofs are ready.')).toEqual([
      'Thank you, I will pass that on.',
      LEAVING,
    ]);
    expect(await came.over()).toEqual(['ended', 'outcome']);
    const { call, lines } = await came.record();
    expect(call.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    expect(lines.map(({ text }) => text)).toEqual(
      expect.arrayContaining([ASKED, 'Do you think they will come?', 'Please say that the proofs are ready.']),
    );
    expect(await came.calls()).toHaveLength(2);

    // One event each, with the joiner's id and nothing that was said.
    const states = came.events.slice(before).filter(({ data }) => data.state === 'operator_asked');
    expect(states.map(({ data, ...rest }) => [data, 'untrusted' in rest])).toEqual([
      [{ state: 'operator_asked', joinerId: 'channel.test-meet' }, false],
    ]);
    const results = came.conversation.flatMap((event) => (event.type === 'forward.result' ? [event.data] : []));
    expect(results.map(({ reached }) => reached)).toEqual(['yes', 'no']);
  });

  it('keeps the operator request visible while reporting audio metrics', async () => {
    let report!: Parameters<NonNullable<TextMeetingMedia['listen']>>[1];
    const home = await waiting((_allowed, cb) => {
      report = cb;
    });
    for (const audio of [{ replyMs: 620 }, { bargeMs: 43 }, { fallback: 'no_audio' }] as const) {
      report(audio);
      await home.quiet();
      expect(home.events.at(-1)?.data).toEqual({ state: 'operator_asked', joinerId: 'channel.test-meet', audio });
    }
  });

  it('can still be sent away, and stops recording, while it waits', async () => {
    const home = await waiting();
    const [stopped] = await home.say('Please stop recording.');
    expect(stopped).toContain('I have stopped the recording.');
    expect(await home.say('Never mind. Please leave the meeting.')).toEqual([LEAVING]);
    await home.pass(5000);
    expect(await home.over()).toEqual(['ended', 'asked_to_leave']);
    expect((await home.record()).call).toMatchObject({ leave_reason: 'asked_to_leave', outcome: { kind: 'ended' } });
  });
});
