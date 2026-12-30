// J3.135: a bridge that talks only to itself is not a guest: its prompts are no turns, and a meeting in
// which nobody spoke leaves no message behind.
import { describe, expect, it } from 'vitest';
import { bridgePrompt, isBridgeSpeech } from '../../src/adapters/channel/phone-meeting/phrases.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type { MeetingPlatform } from '../../src/contracts/index.js';
import { meetingOpening } from '../../src/meetings/behaviour/lines.js';
import { dialRig } from './meeting-rig.js';

const PROMPTS = [
  'You are the only participant in this meeting.',
  'The meeting will end soon.',
  'You are now muted.',
  'This meeting is being recorded.',
  'You are the first participant.',
];

describe('a meeting with nobody in it (J3.135)', () => {
  it('a machine is not a guest', async () => {
    const llm = scriptedLlm([]);
    const rig = dialRig({ llm });
    const run = await rig.meet();
    const relay = rig.twilio.last().call?.relay;
    let over = false;
    void run.done.then(() => {
      over = true;
    });
    for (const prompt of PROMPTS) {
      await rig.twilio.last().bridgeSays(prompt);
      await rig.elapse(30_000);
    }
    expect(over).toBe(false);
    // Nobody speaks and nobody knows when it is over: it leaves after a quarter of an hour, counted from the
    // announcement and not from a prompt. By phone five silent minutes say nothing about who is there (PANT-4256).
    for (let i = 0; i < 5; i += 1) await rig.elapse(60_000);
    expect(over).toBe(false);
    for (let i = 0; i < 11 && !over; i += 1) await rig.elapse(60_000);

    await rig.twilio.last().call?.sessionEnded();
    expect(await run.done).toMatchObject({ state: 'ended', reason: 'silent' });

    expect(llm.calls).toBe(0);
    expect(relay?.spoken()[0]).toBe(
      meetingOpening(
        { receptionistName: 'Example Desk', answersFor: 'Example Studio' },
        { notes: true, audio: false },
        true,
      ),
    );
    expect(rig.outcomes).toHaveLength(1);
    const [record] = rig.outcomes;
    expect(record?.outcome).toEqual({ kind: 'ended', why: 'completed' });
    expect(record?.message).toBeUndefined();
    for (const prompt of PROMPTS) expect(rig.traces()).not.toContain(prompt);
    await rig.stop();
  });

  it('a person is heard among the prompts', async () => {
    const rig = dialRig({ decisions: [{ say: 'Hello. What is it about?', action: null, facts: {} } as never] });
    const run = await rig.meet();
    const { call } = rig.twilio.last();
    await rig.twilio.last().bridgeSays('You are now unmuted.');
    await call?.say('Hi, this is Riley, I think the recording has started already, can you hear me?');
    expect(call?.relay?.spoken().at(-1)).toBe('Hello. What is it about?');
    const left = run.leave('operator');
    await rig.elapse(0);
    // It says that it leaves, and hangs up once that was heard.
    expect(call?.relay?.spoken().at(-1)).toContain('I am leaving the meeting now. Goodbye.');
    expect(rig.twilio.hangUps()).toBe(0);
    await call?.sessionEnded();
    await left;
    await rig.stop();
  });

  it('tells a prompt from a sentence that holds one, on every platform', () => {
    for (const platform of ['zoom', 'google_meet', 'teams', 'webex', 'unknown'] as MeetingPlatform[]) {
      for (const prompt of PROMPTS) expect(isBridgeSpeech(platform, prompt), `${platform}: ${prompt}`).toBe(true);
      expect(isBridgeSpeech(platform, 'Can you tell them that the meeting is locked and Riley cannot get in?')).toBe(
        false,
      );
      expect(isBridgeSpeech(platform, '')).toBe(false);
      expect(bridgePrompt(platform, 'Good morning everyone')).toBeUndefined();
    }
    // One sentence that says two things is taken as the one that matters more.
    expect(bridgePrompt('zoom', 'The meeting has ended. Please wait for the host to start a new one.')).toBe('locked');
  });
});
