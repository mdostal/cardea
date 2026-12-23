// S1.113: a caller who says a stop phrase on a recorded call is obeyed by code, once. The carrier
// recording stops, one audit row without content is written, and the model is told once, as data.
import { describe, expect, it } from 'vitest';
import { STOP_NOTICES } from '../../src/recording/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const say = (text: string) => ({ say: text, action: null });

describe('S1.113 caller-requested stop', () => {
  it('caller stop is honoured once', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    const model = recordingModel([
      say('Thank you, Riley. What is the call about?'),
      say('Of course. The recording has stopped. What is the call about?'),
      say('It is already stopped. How can I help?'),
      say('Thanks, I will pass that on.'),
    ]);
    const rig = recordingPhoneRig(wired, model);

    const call = await rig.carrier.call();
    await call.connect();
    await call.say('Hello, my name is Riley Sample.');
    // Audio recording is running: started once, for this call, and not stopped.
    expect(carrier.started).toEqual([call.callSid]);
    expect(carrier.stopped).toEqual([]);
    const sessionId = 'phone-0001';
    expect(wired.sessions.state(sessionId)).toBe('recording');
    const auditBefore = await home.auditKinds();

    await call.say('Please stop recording.');
    // The control was asked exactly once, the carrier recording was stopped, and the state is final.
    expect(wired.callerStops).toEqual([sessionId]);
    expect(carrier.stopped).toEqual([{ call: call.callSid, recordingId: 'RE0001fixture' }]);
    expect(wired.sessions.state(sessionId)).toBe('stopped');
    expect(wired.changes).toMatchObject([{ sessionId, from: 'recording', to: 'stopped', reason: 'caller_request' }]);

    // One audit row: ids and closed words only.
    expect(await home.recordingAudit()).toEqual([
      {
        kind: 'recording_state_changed',
        actor: 'system',
        session_id: sessionId,
        from_value: 'recording',
        to_value: 'stopped',
        reason: 'caller_request',
        surface: null,
      },
    ]);
    expect(await home.auditKinds()).toEqual([...auditBefore, 'recording_state_changed']);

    // The model input of that turn holds the notice as a `system_notice` part: data, after the party's words.
    const notice = STOP_NOTICES.caller_request;
    expect(notice).toBe("recording was stopped at the caller's request");
    const noticesOf = (i: number) =>
      (model.requests[i]?.input.context ?? []).filter((part) => part.type === 'text' && part.text === notice);
    expect(noticesOf(0)).toEqual([]);
    expect(noticesOf(1)).toEqual([{ type: 'text', text: notice, origin: 'system_notice' }]);
    // The rules are the configured rules on every call: the notice never becomes one.
    expect(model.requests[1]?.input.rules).toBe(model.requests[0]?.input.rules);
    expect(model.requests[1]?.input.rules.text).not.toContain(notice);

    // A second phrase does nothing: no second stop, no second carrier call, no second row, no second notice.
    await call.say('I said stop recording. Do not record me.');
    await call.say('It is about a book design project.');
    expect(wired.callerStops).toEqual([sessionId]);
    expect(carrier.stopped).toHaveLength(1);
    expect(carrier.started).toHaveLength(1);
    expect(await home.recordingAudit()).toHaveLength(1);
    expect(wired.changes).toHaveLength(1);
    expect(noticesOf(2)).toEqual([]);
    expect(noticesOf(3)).toEqual([]);

    // The transcript kept ends with the turn that asked; nothing said after it is held for the call record.
    const facts = wired.sessions.facts(sessionId);
    expect(facts).toMatchObject({
      recordingMode: 'audio',
      recordingState: 'stopped',
      audioRecordingId: 'RE0001fixture',
    });
    expect(facts?.turns.at(-1)).toMatchObject({ idx: 3, role: 'party', text: 'Please stop recording.' });
    // Turn 0 is the greeting; the stop is the party's second turn, and it is the last one kept.
    expect(facts?.transcriptStoppedAtTurn).toBe(4);
    expect(JSON.stringify(facts?.turns)).not.toContain('book design');

    // No audit row holds anything that was said.
    const rows = JSON.stringify(await home.auditRows()).toLowerCase();
    for (const said of ['riley', 'please stop', 'do not record', 'book design']) expect(rows).not.toContain(said);

    // The call ends: the carrier is not asked to stop a recording that is already stopped.
    await call.hangUp();
    expect(carrier.stopped).toHaveLength(1);
    expect(wired.warnings).toEqual([]);
  });

  it('an operator stop on a live call tells the model once, in words that name the operator', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    const model = recordingModel([say('Thank you. What is the call about?'), say('Thank you, go on.'), say('Noted.')]);
    const rig = recordingPhoneRig(wired, model);
    const call = await rig.carrier.call();
    await call.connect();
    await call.say('Hello, my name is Riley Sample.');
    expect(await wired.operatorStop.stop('phone-0001', { via: 'cli' })).toBe('stopped');
    expect(carrier.stopped).toHaveLength(1);
    await call.say('It is about a book design project.', 'Next month.');

    const notices = model.requests.map((request) =>
      (request.input.context ?? [])
        .filter((part) => part.origin === 'system_notice')
        .map((part) => (part.type === 'text' ? part.text : '')),
    );
    expect(notices[1]).toContain(STOP_NOTICES.operator);
    expect(notices[0]).not.toContain(STOP_NOTICES.operator);
    expect(notices[2]).not.toContain(STOP_NOTICES.operator);
    expect(notices.flat()).not.toContain(STOP_NOTICES.caller_request);
    // Nothing said after the operator's stop is kept either.
    expect(JSON.stringify(wired.sessions.facts('phone-0001')?.turns)).not.toContain('book design');
    expect(wired.callerStops).toEqual([]);
    expect(await home.recordingAudit()).toMatchObject([{ actor: 'operator', reason: 'operator', surface: 'cli' }]);
  });

  it('a stop while the carrier recording is still starting stops it as soon as it exists', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const wired = wireRecording(home, 'phone', fakeRecorder().recorder);
    const stopped: string[] = [];
    let release: (handle: { recordingId: string; stop(): Promise<void> }) => void = () => {};
    wired.sessions.open('s-1', { mode: 'audio' });
    const starting = wired.sessions.startAudio(
      's-1',
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const stop = wired.sessions.stop('s-1');
    release({ recordingId: 'RE9', stop: async () => void stopped.push('RE9') });
    await starting;
    expect(await stop).toEqual({ result: 'stopped' });
    expect(stopped.length).toBeGreaterThanOrEqual(1);
    expect(await wired.sessions.stop('s-1')).toEqual({ result: 'already_stopped' });
    // Nothing starts a recording again after a stop.
    await wired.sessions.startAudio('s-1', async () => {
      throw new Error('must not be called');
    });
    expect(wired.sessions.state('s-1')).toBe('stopped');
  });
});
