// PANT-2384: the caller who asks to stop recording always hears that it was done, from code and once,
// and never hears it when the carrier could not stop the recording.
import { describe, expect, it } from 'vitest';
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
