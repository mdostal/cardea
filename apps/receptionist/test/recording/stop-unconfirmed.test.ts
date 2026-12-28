// PANT-2399: a stop the carrier does not confirm. Nobody is told that the recording stopped until it
// did: not the caller, not the model, not the operator. The carrier is asked again, and nothing said
// after the request is kept whatever it answers.
import { describe, expect, it } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { RecordingStopError, STOP_NOTICES, STOP_RETRY_MS } from '../../src/recording/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const ID = 'phone-0001';
const say = (text: string) => ({ say: text, action: null });
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Timers the test fires by hand. */
function retries() {
  const waiting: { fn: () => void; ms: number }[] = [];
  return {
    waiting,
    later: (fn: () => void, ms: number) => {
      const entry = { fn, ms };
      waiting.push(entry);
      return () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) waiting.splice(at, 1);
      };
    },
    async fire() {
      waiting.shift()?.fn();
      await settle();
    },
  };
}

async function recordedCall() {
  const home = await recordingHome();
  await home.setAudio('true');
  const behaviour = { failStop: true };
  const carrier = fakeRecorder(behaviour);
  const timers = retries();
  const wired = wireRecording(home, 'phone', carrier.recorder, undefined, timers.later);
  const model = recordingModel([say('Go on.'), say('One.'), say('Two.'), say('Three.')]);
  const rig = recordingPhoneRig(wired, model);
  const call = await rig.carrier.call();
  const relay = await call.connect();
  await call.say('Hello.');
  const told = (i: number) =>
    (model.requests[i]?.input.context ?? []).flatMap((p) =>
      p.type === 'text' && p.origin === 'system_notice' ? [p.text] : [],
    );
  const heard = () => JSON.stringify(relay.texts());
  const audit = async () => (await home.recordingAudit()).map((row) => `${row.actor} ${row.to_value} ${row.reason}`);
  return { home, behaviour, carrier, timers, wired, call, told, heard, audit };
}

describe('a stop the carrier does not confirm', () => {
  it('is never called stopped, and is told once a later try succeeds', async () => {
    const { behaviour, carrier, timers, wired, call, told, heard, audit } = await recordedCall();
    await call.say('Please stop recording.');
    expect(heard()).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(told(1)).toContain(STOP_NOTICES.carrier_unconfirmed);
    expect(told(1)).not.toContain(STOP_NOTICES.caller_request);
    expect(wired.changes.map((c) => [c.from, c.to, c.reason])).toEqual([
      ['recording', 'stopped', 'caller_request'],
      ['stopped', 'stopped', 'carrier_unconfirmed'],
    ]);
    expect(await audit()).toEqual(['system stopped caller_request', 'system stopped carrier_unconfirmed']);

    // Fails once more, then works.
    expect(timers.waiting.map((t) => t.ms)).toEqual([STOP_RETRY_MS[0]]);
    await timers.fire();
    expect(timers.waiting.map((t) => t.ms)).toEqual([STOP_RETRY_MS[1]]);
    behaviour.failStop = false;
    await timers.fire();
    expect(timers.waiting).toEqual([]);
    expect(carrier.stopped).toHaveLength(3);
    expect(wired.changes.at(-1)).toMatchObject({ from: 'stopped', to: 'stopped', reason: 'carrier_confirmed' });

    await call.say('Something private.', 'And more.');
    expect(heard().split(STOP_ACKNOWLEDGEMENT)).toHaveLength(2);
    expect(told(2)).toContain(STOP_NOTICES.carrier_confirmed);
    expect((await audit()).at(-1)).toBe('system stopped carrier_confirmed');
    await call.hangUp();
    await settle();
    expect(carrier.stopped).toHaveLength(3);
    expect(wired.changes.map((c) => c.reason)).not.toContain('carrier_never_confirmed');
    expect(await audit()).not.toContain('system stopped carrier_never_confirmed');
    expect(JSON.stringify(wired.sessions.facts(ID)?.turns)).not.toContain('private');
  });

  it('that never works is tried a fixed number of times and once more at the end', async () => {
    const { carrier, timers, wired, call, heard, audit } = await recordedCall();
    await call.say('Please stop recording.');
    for (const _ of STOP_RETRY_MS) await timers.fire();
    expect(timers.waiting).toEqual([]);
    expect(carrier.stopped).toHaveLength(1 + STOP_RETRY_MS.length);
    await call.say('Something private.');
    await call.hangUp();
    await settle();
    expect(carrier.stopped).toHaveLength(2 + STOP_RETRY_MS.length);
    expect(heard()).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(wired.changes.at(-1)).toMatchObject({ from: 'stopped', to: 'stopped', reason: 'carrier_never_confirmed' });
    expect((await audit()).at(-1)).toBe('system stopped carrier_never_confirmed');
    expect(wired.sessions.facts(ID)?.recordingState).toBe('stopped');
    expect(JSON.stringify(wired.sessions.facts(ID)?.turns)).not.toContain('private');
  });

  it('is tried once more when the call ends first, and no retry is left behind', async () => {
    const { behaviour, carrier, timers, wired, call, audit } = await recordedCall();
    await call.say('Please stop recording.');
    behaviour.failStop = false;
    await call.hangUp();
    await settle();
    expect(carrier.stopped).toHaveLength(2);
    expect(timers.waiting).toEqual([]);
    expect(wired.changes.at(-1)?.reason).toBe('carrier_confirmed');
    expect((await audit()).at(-1)).toBe('system stopped carrier_confirmed');
  });

  it('is told to the operator who asked, and to a caller who asks after them', async () => {
    const { behaviour, timers, wired, call, heard } = await recordedCall();
    for (const _ of [1, 2]) {
      await expect(wired.operatorStop.stop(ID, { via: 'api' })).rejects.toBeInstanceOf(RecordingStopError);
    }
    await call.say('Please stop recording.');
    expect(heard()).not.toContain(STOP_ACKNOWLEDGEMENT);
    behaviour.failStop = false;
    await timers.fire();
    await call.say('Thank you.');
    expect(heard()).toContain(STOP_ACKNOWLEDGEMENT);
    expect(wired.changes.map((c) => c.reason)).toEqual([
      'operator',
      'carrier_unconfirmed',
      'caller_request',
      'carrier_confirmed',
    ]);
    await call.hangUp();
  });

  it('is not reported as a stop once the operator started recording again', async () => {
    const { behaviour, carrier, timers, wired, call } = await recordedCall();
    await expect(wired.operatorStop.stop(ID, { via: 'api' })).rejects.toBeInstanceOf(RecordingStopError);
    await wired.operatorStart.start(ID, { via: 'api' });
    behaviour.failStop = false;
    await timers.fire();
    // The first recording is stopped at last; the second goes on and the call counts as recorded.
    expect(carrier.stopped.map((s) => s.recordingId)).toEqual(['RE0001fixture', 'RE0001fixture']);
    expect(wired.changes.at(-1)).toMatchObject({ to: 'recording', reason: 'operator' });
    expect(wired.sessions.state(ID)).toBe('recording');
    expect(wired.sessions.takeNotice(ID)).toBeUndefined();
    await call.hangUp();
    expect(carrier.stopped.at(-1)?.recordingId).toBe('RE0002fixture');
  });
});
