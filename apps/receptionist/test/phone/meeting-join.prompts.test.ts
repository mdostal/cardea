// J3.135: a bridge that talks only to itself is not a guest: its prompts are no turns, and a meeting in
// which nobody spoke leaves no message behind.
import { describe, expect, it } from 'vitest';
import { bridgePrompt, isBridgeSpeech } from '../../src/adapters/channel/phone-twilio/meeting-phrases.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type { MeetingPlatform } from '../../src/contracts/index.js';
import { meetingAnnouncement } from '../../src/meetings/runner.js';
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
    // Nobody speaks: the silence limit ends it, counted from the announcement and not from a prompt.
    for (let i = 0; i < 6 && !over; i += 1) await rig.elapse(60_000);

    await run.done;

    expect(llm.calls).toBe(0);
    expect(relay?.spoken()[0]).toBe(meetingAnnouncement('Example Desk', 'Example Studio'));
    expect(rig.outcomes).toHaveLength(1);
    const [record] = rig.outcomes;
    expect(record?.outcome).toEqual({ kind: 'ended', why: 'limit_silence' });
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
    await run.leave('operator');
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
