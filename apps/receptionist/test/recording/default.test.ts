// S1.115: the receptionist's stored recording default decides. On the phone path `true` records
// audio, starting only after the announcement was spoken; `false` records no audio; and an
// unanswered question (`null`) lets no call go live and is a doctor failure naming the question.
import { describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../src/channels/scripted.js';
import {
  RECORDING_ANNOUNCEMENT,
  RecordingNotChosenError,
  recordingDoctorFindings,
  recordingFinding,
} from '../../src/recording/index.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, STUDIO, wireRecording } from './support.js';

const replies = () => scriptedLlm([{ say: 'Thank you. What is the call about?', action: null }]);

describe('S1.115 the recording default', () => {
  it('default decides, null blocks', async () => {
    const home = await recordingHome();

    // null: the question was never answered. The call is refused with a busy signal and never answered.
    const unanswered = fakeRecorder();
    const blocked = recordingPhoneRig(wireRecording(home, 'phone', unanswered.recorder), replies());
    const refused = await blocked.carrier.call();
    expect(refused.busy).toBe(true);
    expect(refused.relayNode).toBeUndefined();
    expect(blocked.channel.activeCalls()).toBe(0);
    expect(unanswered.started).toEqual([]);
    expect(blocked.warnings).toEqual(['a call was refused: its first words or the recording choice could not be read']);
    // The host refuses a session too, whatever the channel: nothing is created.
    const wired = wireRecording(home, 'phone', unanswered.recorder);
    const begin = wired.recording.begin({ sessionId: 's-1', channelSessionRef: 'call-1' });
    await expect(begin).rejects.toBeInstanceOf(RecordingNotChosenError);
    await expect(begin).rejects.toThrow(/Record call audio\?/);
    await expect(begin).rejects.toThrow(/recording\.audio_default/);
    expect(wired.sessions.state('s-1')).toBeUndefined();
    // The doctor: a failure that names the wizard's question once a channel could take a call.
    const finding = recordingFinding(STUDIO, { audioDefault: null, announce: true, perCallOverride: true }, true);
    expect(finding?.level).toBe('fail');
    expect(finding?.message).toContain('"Call recording" step asks "Record call audio?"');
    expect(finding?.fix).toContain('cardea settings set studio recording.audio_default');
    // A receptionist with no channel cannot take a call, so it has nothing to fail on yet.
    expect(await recordingDoctorFindings(home.h.home)).toEqual([]);

    // false: a call goes live, no announcement, and no audio is ever requested.
    await home.setAudio('false');
    const off = fakeRecorder();
    const wiredOff = wireRecording(home, 'phone', off.recorder);
    const quiet = recordingPhoneRig(wiredOff, replies());
    const plain = await quiet.carrier.call();
    expect(plain.busy).toBe(false);
    expect(plain.relayNode?.attrs.welcomeGreeting).toBe(quiet.config.greeting);
    await plain.connect();
    await plain.say('Hello, my name is Riley Sample.');
    expect(off.started).toEqual([]);
    expect(wiredOff.sessions.facts('phone-0001')).toMatchObject({ recordingMode: 'transcript_only' });
    await plain.hangUp();
    expect(off.stopped).toEqual([]);
    expect(await recordingDoctorFindings(home.h.home)).toEqual([
      { level: 'ok', message: 'studio: no audio is recorded; a transcript is kept.' },
    ]);

    // true: the announcement is spoken, and only after it (at the caller's first turn) does audio start.
    await home.setAudio('true');
    const on = fakeRecorder();
    const wiredOn = wireRecording(home, 'phone', on.recorder);
    const recorded = recordingPhoneRig(wiredOn, replies());
    const live = await recorded.carrier.call();
    expect(live.relayNode?.attrs.welcomeGreeting).toBe(`${RECORDING_ANNOUNCEMENT} ${recorded.config.greeting}`);
    await live.connect();
    // Answered and connected, the announcement is being spoken: nothing is recorded yet.
    expect(on.started).toEqual([]);
    await live.say('Hello, my name is Riley Sample.');
    expect(on.started).toEqual([live.callSid]);
    expect(wiredOn.sessions.facts('phone-0001')).toMatchObject({
      recordingMode: 'audio',
      recordingState: 'on',
      audioRecordingId: 'RE0001fixture',
    });
    // The call ends: the recording ends with it, with no audit row (nobody asked for a stop).
    await live.hangUp();
    expect(on.stopped).toEqual([{ call: live.callSid, recordingId: 'RE0001fixture' }]);
    expect(await home.recordingAudit()).toEqual([]);
    expect((await recordingDoctorFindings(home.h.home))[0]?.message).toMatch(/recorded as audio through the carrier/);

    // true, but the runtime does not report audio recording, or no recorder is wired: transcript only.
    for (const wiredNoAudio of [
      wireRecording(home, 'phone', fakeRecorder().recorder, false),
      wireRecording(home, 'phone'),
    ]) {
      expect(await wiredNoAudio.recording.mode()).toBe('transcript_only');
      expect(await wiredNoAudio.recording.announcement()).toBeUndefined();
    }

    // true, and the carrier refuses to start: the call goes on, and its record says transcript only.
    const failing = fakeRecorder({ failStart: true });
    const wiredFailing = wireRecording(home, 'phone', failing.recorder);
    const degraded = recordingPhoneRig(wiredFailing, replies());
    const still = await degraded.carrier.call();
    await still.connect();
    await still.say('Hello.');
    expect(failing.started).toHaveLength(1);
    expect(wiredFailing.sessions.facts('phone-0001')).toMatchObject({ recordingMode: 'transcript_only' });
    expect(wiredFailing.sessions.facts('phone-0001')).not.toHaveProperty('audioRecordingId');
    expect(wiredFailing.warnings).toEqual([
      'the carrier recording could not be started; this call keeps a transcript only',
    ]);
  });
});
