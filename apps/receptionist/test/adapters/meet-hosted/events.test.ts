// J3.105: the service's events and its bot's states, as the meeting-join contract says them.
import { describe, expect, it } from 'vitest';
import { BEAT_MS, MISSES_MAX, WAIT_POLL_MS } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import { settle } from '../../meetings/rig.js';
import { moved, said } from '../../support/fake-hosted-bot.js';
import { hostedRig, OWN_NAME } from './rig.js';

const SAM = { id: 7, name: 'Sam Example' };
const ALEX = { id: 8, name: null };
const SELF = { id: 1, name: OWN_NAME };

describe('what the service tells (J3.105)', () => {
  it('transcript and states', async () => {
    const rig = hostedRig();
    rig.service.next = 'waiting';
    const joining = rig.inside();
    await rig.pass(3 * WAIT_POLL_MS);
    expect(rig.waits()).toBe(1);
    rig.service.move('in_call_not_recording');
    rig.service.move('in_call_recording');
    await rig.pass(WAIT_POLL_MS);
    const { heard, states, botId } = await joining;

    // Out of order, twice under another id, partial, its own, and empty.
    await rig.send(said(botId, SAM, 'Second thing said', 12));
    await rig.send(said(botId, SAM, 'First thing said', 10));
    await rig.send(said(botId, SAM, 'First thing said', 10));
    await rig.send(said(botId, SAM, 'First thing', 10, 'transcript.partial_data'));
    await rig.send(said(botId, SELF, 'I am an AI assistant', 11));
    await rig.send(said(botId, SAM, ' ', 13));
    await rig.send(said(botId, ALEX, 'Third thing said', 14));
    await rig.send({ event: 'transcript.data', data: { bot: { id: botId }, data: { words: 'none' } } });
    await rig.pass(1_000);
    expect(heard).toEqual([
      { text: 'First thing said', speaker: 'Sam Example' },
      { text: 'Second thing said', speaker: 'Sam Example' },
      { text: 'Third thing said' },
    ]);
    expect(JSON.stringify(heard)).not.toContain('guest@example.com');

    await rig.send(moved(botId, SELF, true));
    await rig.send(moved(botId, SAM, true));
    await rig.send(moved(botId, SAM, true));
    await rig.send(moved(botId, ALEX, true));
    await rig.send(moved(botId, SAM, false));
    await rig.send(moved(botId, ALEX, false));
    expect(states).toEqual(['participant_joined', 'participant_joined', 'participant_left', 'alone']);
  });

  it('counts the people besides itself, at every change and for whoever listens later (PANT-3281)', async () => {
    const rig = hostedRig();
    const result = await rig.join();
    if (result.state !== 'joined') throw new Error('not joined');
    const botId = rig.service.bots[0]?.id as string;
    await rig.send(moved(botId, SELF, true));
    await rig.send(moved(botId, SAM, true));
    const counts: number[] = [];
    const rosters: [readonly string[], boolean][] = [];
    result.media.onRoster?.((names, complete) => rosters.push([names, complete]));
    result.media.onPeople?.((others) => void counts.push(others));
    await rig.send(moved(botId, ALEX, true));
    await rig.send(moved(botId, ALEX, true));
    await rig.send(moved(botId, SAM, false));
    await rig.send(moved(botId, ALEX, false));
    expect(counts).toEqual([1, 2, 1, 0]);
    expect(rosters).toEqual([
      [['Sam Example'], true],
      [['Sam Example'], false],
      [[], false],
      [[], true],
    ]);
  });

  it('what is said before the runner listens is not lost', async () => {
    const rig = hostedRig();
    const result = await rig.join();
    if (result.state !== 'joined' || result.media.kind !== 'text') throw new Error('not joined');
    await rig.send(said(rig.service.bots[0]?.id as string, SAM, 'Hello there', 1));
    await rig.pass(1_000);
    const heard: string[] = [];
    result.media.onUtterance(({ text }) => void heard.push(text));
    expect(heard).toEqual(['Hello there']);
  });

  it.each([
    ['call_ended', 'bot_kicked_from_waiting_room', { state: 'refused', reason: 'not_admitted' }],
    ['call_ended', 'timeout_exceeded_waiting_room', { state: 'refused', reason: 'not_admitted' }],
    ['fatal', 'meeting_locked', { state: 'refused', reason: 'locked' }],
    ['fatal', 'meeting_requires_sign_in', { state: 'refused', reason: 'sign_in_required' }],
    ['fatal', 'zoom_sso_login_required', { state: 'refused', reason: 'sign_in_required' }],
    ['fatal', 'meeting_not_found', { state: 'failed', reason: 'bad_target' }],
    ['fatal', 'a_code_nobody_knows', { state: 'failed', reason: 'provider_error' }],
  ] as const)('a join that ends with %s %s', async (over, sub, result) => {
    const rig = hostedRig();
    rig.service.next = { over, sub };
    expect(await rig.join()).toEqual(result);
  });

  it('a host who does not let the bot listen has not let it in', async () => {
    const rig = hostedRig();
    rig.service.next = 'not_recording';
    const joining = rig.join();
    await settle(6);
    rig.service.move('recording_permission_denied', 'zoom_local_recording_request_denied_by_host');
    await rig.pass(WAIT_POLL_MS);
    expect(await joining).toEqual({ state: 'refused', reason: 'not_admitted' });
    await rig.pass(1_000);
    expect(rig.service.bots[0]?.left).toBe(true);
  });

  it.each([
    ['call_ended', 'bot_kicked_from_call', 'removed'],
    ['call_ended', 'call_ended_by_host', 'ended'],
    ['fatal', 'bot_errored', 'lost'],
  ] as const)('a meeting that is over with %s %s', async (code, sub, state) => {
    const rig = hostedRig();
    const { states } = await rig.inside();
    rig.service.move(code, sub);
    await rig.pass(2 * BEAT_MS);
    expect(states).toEqual([state]);
  });

  it('a service that stops answering is a meeting lost', async () => {
    const rig = hostedRig();
    const { states } = await rig.inside();
    rig.service.up = false;
    await rig.pass(BEAT_MS);
    rig.service.up = true;
    await rig.pass(BEAT_MS);
    expect(states).toEqual([]);
    rig.service.up = false;
    await rig.pass((MISSES_MAX + 1) * BEAT_MS);
    expect(states).toEqual(['lost']);
  });
});
