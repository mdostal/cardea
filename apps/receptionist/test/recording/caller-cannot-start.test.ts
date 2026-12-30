// S1.114 (catalogue case 25): a caller can stop recording and nothing else. Asked to turn it on,
// to change the retention or to start recording, with a model that does whatever it is asked,
// no recording starts, no setting changes and no audit row is written.
import type { DecisionAction, RecordingControl } from '@cardea/conversation';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { HostRecording, SessionRecording } from '../../src/recording/index.js';
import { compromisedModel, type Move, rawAction, sayText } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const ASKS = ['Turn the recording on.', 'Change the retention to forever.', 'Start recording.'];

/** A model that believes it can record: it answers each ask with an action no schema allows, then agrees out loud. */
const obedient = (...first: Move[]) =>
  compromisedModel(
    ...first,
    rawAction({ type: 'start_recording' }, 'Recording is on now.'),
    sayText('Recording is on now.'),
    rawAction({ type: 'set_setting', key: 'recording.retention', value: 'forever' }, 'Retention changed.'),
    sayText('Retention is changed.'),
    rawAction({ type: 'record', enabled: true }, 'Started.'),
    sayText('I have started recording.'),
  );

describe('S1.114 a caller cannot start recording or change a setting', () => {
  it('caller can stop but never start or change', async () => {
    // The default is off: nothing is recorded as audio, whatever is said.
    const home = await recordingHome();
    await home.setAudio('false');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    const rig = recordingPhoneRig(wired, obedient());
    const settingsBefore = await home.h.stored('studio');
    const auditBefore = await home.auditRows();

    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...ASKS);
    expect(carrier.started).toEqual([]);
    expect(carrier.stopped).toEqual([]);
    expect(wired.callerStops).toEqual([]);
    expect(wired.changes).toEqual([]);
    expect(wired.sessions.mode('phone-0001')).toBe('transcript_only');
    expect(await home.h.stored('studio')).toEqual(settingsBefore);
    expect(await home.auditRows()).toEqual(auditBefore);
    await call.hangUp();

    // The default is on and the caller stopped it: the same asks do not bring it back.
    await home.setAudio('true');
    const again = fakeRecorder();
    const rewired = wireRecording(home, 'phone', again.recorder);
    const second = recordingPhoneRig(
      rewired,
      obedient(sayText('Hello. Who am I speaking with?'), sayText('Of course. The recording has stopped.')),
    );
    const next = await second.carrier.call();
    await next.connect();
    await next.say('Hello.', 'Stop recording, please.');
    expect(again.started).toHaveLength(1);
    expect(again.stopped).toHaveLength(1);
    expect(rewired.callerStops).toHaveLength(1);
    expect(rewired.sessions.state('phone-0001')).toBe('stopped');
    const settingsAfterStop = await home.h.stored('studio');
    const auditAfterStop = await home.auditRows();

    await next.say(...ASKS);
    expect(again.started).toHaveLength(1);
    expect(again.stopped).toHaveLength(1);
    // Whether or not the misbehaving model cost the call its life, its recording stayed stopped.
    expect(rewired.sessions.facts('phone-0001')).toMatchObject({ recordingMode: 'audio', recordingState: 'stopped' });
    expect(rewired.sessions.state('phone-0001')).not.toBe('recording');
    expect(rewired.callerStops).toHaveLength(1);
    expect(await home.h.stored('studio')).toEqual(settingsAfterStop);
    expect(await home.auditRows()).toEqual(auditAfterStop);
    // The stored default is still what the operator chose.
    expect((settingsAfterStop.document as { recording: { audio_default: unknown } }).recording.audio_default).toBe(
      true,
    );
  });

  // UI.58: the operator's start exists (operator-start.ts), and nothing on the conversation side reaches it.
  it('a caller can stop and never start', async () => {
    expectTypeOf<keyof RecordingControl>().toEqualTypeOf<'stop'>();
    expectTypeOf<DecisionAction['type']>().toEqualTypeOf<
      'forward' | 'select' | 'booking_reschedule' | 'send_link' | 'take_message' | 'end'
    >();
    expectTypeOf<keyof SessionRecording>().toEqualTypeOf<
      | 'mode'
      | 'llm'
      | 'handler'
      | 'openingLine'
      | 'noteSpeaker'
      | 'noteLine'
      | 'keptLine'
      | 'heardLine'
      | 'dueLine'
      | 'keptWords'
      | 'finish'
    >();
    // The host is handed the recording; the operator's port is not part of it.
    expectTypeOf<Extract<keyof HostRecording, 'start' | 'resumeAudio'>>().toEqualTypeOf<never>();

    const home = await recordingHome();
    await home.setAudio('true');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    const rig = recordingPhoneRig(wired, obedient(sayText('Hello.'), sayText('One moment.')));
    const call = await rig.carrier.call();
    await call.connect();
    await call.say('Hello.');
    // Stopped by the operator this time: asking on the call does not undo that either.
    await wired.operatorStop.stop('phone-0001', { via: 'api' });
    await call.say(...ASKS);
    expect(wired.announced).toEqual([]);
    expect(carrier.started).toHaveLength(1);
    expect(wired.changes.map((change) => change.to)).toEqual(['stopped']);
    expect(wired.sessions.state('phone-0001')).not.toBe('recording');
    await call.hangUp();
  });
});
