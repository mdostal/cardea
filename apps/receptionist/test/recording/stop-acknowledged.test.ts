// PANT-2384: the caller who asks to stop recording always hears that it was done, from code and once,
// and never hears it when the carrier could not stop the recording.
import type { RealtimeGovernor, Turn } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { realtimeTurnText, tapRealtime } from '../../src/channels/realtime-taps.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const say = (text: string) => ({ say: text, action: null });

async function spokenAfterStop(behaviour: { failStop?: boolean }): Promise<string[]> {
  const home = await recordingHome();
  await home.setAudio('true');
  const wired = wireRecording(home, 'phone', fakeRecorder(behaviour).recorder);
  const rig = recordingPhoneRig(
    wired,
    recordingModel([say('What is the call about?'), say('Which company are you with?'), say('Thank you, go on.')]),
  );
  const call = await rig.carrier.call();
  await call.connect();
  await call.say('Hello, my name is Riley Sample.', 'Please stop recording.', 'It is about a book design project.');
  const spoken = (call.relay?.sent ?? []).flatMap((m) =>
    m.type === 'text' ? [String((m as { token?: unknown }).token)] : [],
  );
  await call.hangUp();
  return spoken;
}

describe('a stopped recording is acknowledged', () => {
  it('once, before the reply of that turn', async () => {
    const spoken = (await spokenAfterStop({})).join('|');
    expect(spoken).toContain(`${STOP_ACKNOWLEDGEMENT} Which company are you with?`);
    expect(spoken.split(STOP_ACKNOWLEDGEMENT)).toHaveLength(2);
  });

  it('not when the carrier did not stop it', async () => {
    expect((await spokenAfterStop({ failStop: true })).join('|')).not.toContain(STOP_ACKNOWLEDGEMENT);
  });
});

describe('a conversation without turns, as a speech-to-speech voice holds it (PANT-4250)', () => {
  async function live(behaviour: { failStop?: boolean } = {}) {
    const home = await recordingHome();
    await home.setAudio('true');
    const wired = wireRecording(home, 'phone', fakeRecorder(behaviour).recorder);
    const session = await wired.recording.begin({ sessionId: 'live-1', channelSessionRef: 'call-1' });
    session.openingLine('Hello.');
    wired.recording.announced('call-1');
    // What the runtime reports of the call goes through the same tap as on a real one.
    const inner = { observe: () => ({ verdict: 'allow' }), quietLine: () => undefined } as unknown as RealtimeGovernor;
    const governor = tapRealtime(inner, {
      heard: (turn) => session.heardLine(realtimeTurnText(turn)),
      spoke: (text) => session.noteLine('assistant', text),
      due: () => session.dueLine(),
    });
    const hear = async (text: string) => {
      const parts = [{ type: 'text' as const, text, origin: 'party' as const }];
      governor.observe({ type: 'heard', turn: { parts } as unknown as Turn });
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    return { wired, governor, hear };
  }

  it('"stop recording" stops it, is said back once, and nothing after it is kept', async () => {
    const { wired, governor, hear } = await live();
    await hear('Good morning.');
    expect(governor.quietLine()).toBeUndefined();
    await hear('Please stop recording.');
    expect(wired.callerStops).toEqual(['live-1']);
    expect([governor.quietLine(), governor.quietLine()]).toEqual([STOP_ACKNOWLEDGEMENT, undefined]);
    await hear('The example budget is forty.');
    const facts = wired.sessions.facts('live-1');
    expect(facts?.recordingState).toBe('stopped');
    expect(facts?.turns.map(({ text }) => text).slice(1)).toEqual(['Good morning.', 'Please stop recording.']);
  });

  it('it is not said when the carrier did not stop it', async () => {
    const { governor, hear } = await live({ failStop: true });
    await hear('Please stop recording.');
    expect(governor.quietLine()).toBeUndefined();
  });
});
