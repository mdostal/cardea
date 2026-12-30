// PANT-4294: the short announcement names no way out, so on a turn that mentions recording the model is told how it
// stands and what stops it. It answers truthfully and passes over nobody. The model still controls nothing.
import { describe, expect, it } from 'vitest';
import { RECORDING_NOW } from '../../src/recording/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const say = (text: string) => ({ say: text, action: null });
const ALL = Object.values(RECORDING_NOW) as string[];

async function noticesOn(audio: 'true' | 'false', lines: string[]) {
  const home = await recordingHome();
  await home.setAudio(audio);
  const wired = wireRecording(home, 'phone', fakeRecorder().recorder);
  const model = recordingModel(lines.map((_, i) => say(`Answer ${i}. What is the call about?`)));
  const call = await recordingPhoneRig(wired, model).carrier.call();
  await call.connect();
  await call.say(...lines);
  return {
    wired,
    notices: model.requests.map(({ input }) =>
      input.context.flatMap((part) =>
        part.type === 'text' && part.origin === 'system_notice' && ALL.includes(part.text) ? [part.text] : [],
      ),
    ),
  };
}

describe('how recording stands, for the model', () => {
  it('a question gets the truth, and an objection code does not know gets the words that stop it', async () => {
    const { notices, wired } = await noticesOn('true', [
      'Hello, my name is Riley Sample.',
      'Is this being recorded?',
      'That recording business makes me shy.',
    ]);
    expect(notices).toEqual([[], [RECORDING_NOW.audio], [RECORDING_NOW.audio]]);
    expect(RECORDING_NOW.audio).toMatch(/say yes.*"stop recording" stops it/);
    expect(wired.callerStops).toEqual([]);
  });

  it('a call whose sound is not recorded says so, and one that stopped says that', async () => {
    expect((await noticesOn('false', ['Is this being recorded?'])).notices).toEqual([[RECORDING_NOW.text]]);
    const { notices, wired } = await noticesOn('true', ["I'd rather not be recorded.", 'Is this still recorded?']);
    expect(wired.callerStops).toHaveLength(1);
    expect(notices.at(-1)).toEqual([RECORDING_NOW.stopped]);
  });

  it('a call whose announcement was not heard keeps a transcript only', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    await wired.recording.begin({ sessionId: 'call-a', channelSessionRef: 'carrier-a' });
    wired.recording.announced('carrier-a', false);
    await expect.poll(() => wired.sessions.mode('call-a')).toBe('transcript_only');
    expect(carrier.started).toEqual([]);
  });
});
