// PANT-2399: a caller stop that the carrier does not confirm. The model is told the stop was asked for and
// is not confirmed, the caller hears no acknowledgement, the carrier stop is tried again a fixed number of
// times and once more when the call ends, and a `recording.state` change and an audit row say what the
// carrier did. Nothing said after the request is kept, whatever the carrier does.
import { describe, expect, it, vi } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { STOP_NOTICES, UNCONFIRMED_STOP_NOTICES } from '../../src/recording/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, wireRecording } from './support.js';

const say = (text: string) => ({ say: text, action: null });
const SESSION = 'phone-0001';
const RECORDING_NOTICES = new Set<string>([...Object.values(STOP_NOTICES), ...Object.values(UNCONFIRMED_STOP_NOTICES)]);

async function stopUnconfirmed(behaviour: { failStop?: boolean; failStops?: number }, delays: readonly number[]) {
  const home = await recordingHome();
  await home.setAudio('true');
  const carrier = fakeRecorder(behaviour);
  const wired = wireRecording(home, 'phone', carrier.recorder, undefined, delays);
  const model = recordingModel([
    say('What is the call about?'),
    say('Which company are you with?'),
    say('Thank you, go on.'),
    say('Noted.'),
  ]);
  const rig = recordingPhoneRig(wired, model);
  const call = await rig.carrier.call();
  await call.connect();
  await call.say('Hello, my name is Riley Sample.', 'Please stop recording.');
  const spoken = () =>
    (call.relay?.sent ?? []).flatMap((m) => (m.type === 'text' ? [String((m as { token?: unknown }).token)] : []));
  const notices = () =>
    model.requests.map((request) =>
      (request.input.context ?? [])
        .filter((part) => part.origin === 'system_notice')
        .map((part) => (part.type === 'text' ? part.text : ''))
        .filter((text) => RECORDING_NOTICES.has(text)),
    );
  const carrierChanges = () => wired.changes.filter((c) => c.carrier !== undefined);
  return { home, carrier, wired, call, spoken, notices, carrierChanges };
}

describe('a caller stop the carrier does not confirm', () => {
  it('a failure then a success: not confirmed at first, the acknowledgement with the next reply', async () => {
    const t = await stopUnconfirmed({ failStops: 1 }, [0]);

    // The stop turn: the model hears it is not confirmed, never that it stopped; the caller hears nothing fixed.
    expect(t.notices()[1]).toEqual([UNCONFIRMED_STOP_NOTICES.caller_request]);
    expect(t.notices()[1]).not.toContain(STOP_NOTICES.caller_request);
    expect(t.spoken().join('|')).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(t.wired.sessions.state(SESSION)).toBe('stopped');
    // (A try with no wait may already have run by now; the first change is the unconfirmed stop.)
    expect(t.carrierChanges()[0]).toMatchObject({
      sessionId: SESSION,
      from: 'recording',
      to: 'stopped',
      reason: 'caller_request',
      carrier: 'unconfirmed',
    });

    // The carrier stop is tried again, and the second try succeeds.
    await vi.waitFor(() => expect(t.carrier.stopped).toHaveLength(2));
    await vi.waitFor(() => expect(t.carrierChanges()).toHaveLength(2));
    expect(t.carrierChanges()[1]).toMatchObject({ from: 'stopped', to: 'stopped', carrier: 'confirmed' });

    // The next reply carries the acknowledgement, once; the model now hears that it stopped.
    await t.call.say('It is about a book design project.');
    expect(t.spoken().join('|')).toContain(`${STOP_ACKNOWLEDGEMENT} Thank you, go on.`);
    expect(t.notices()[2]).toEqual([STOP_NOTICES.caller_request]);
    await t.call.say('Next month.');
    expect(t.spoken().join('|').split(STOP_ACKNOWLEDGEMENT)).toHaveLength(2);
    expect(t.notices()[3]).toEqual([]);

    // Audit: one state change, then what the carrier did; ids and closed words only.
    expect(await t.home.recordingAudit()).toHaveLength(1);
    expect(await t.home.carrierAudit()).toEqual([
      expect.objectContaining({ kind: 'recording_carrier_stop', session_id: SESSION, to_value: 'unconfirmed' }),
      expect.objectContaining({ kind: 'recording_carrier_stop', session_id: SESSION, to_value: 'confirmed' }),
    ]);
    // Nothing said after the request is kept.
    expect(JSON.stringify(t.wired.sessions.facts(SESSION)?.turns)).not.toContain('book design');

    // The call ends: no further carrier stop.
    await t.call.hangUp();
    expect(t.carrier.stopped).toHaveLength(2);
    const rows = JSON.stringify(await t.home.auditRows()).toLowerCase();
    for (const said of ['riley', 'please stop', 'book design']) expect(rows).not.toContain(said);
  });

  it('a permanent failure: a fixed number of tries, one more at the end, never confirmed, never acknowledged', async () => {
    const t = await stopUnconfirmed({ failStop: true }, [0, 0]);
    // The first try and the two further tries.
    await vi.waitFor(() => expect(t.carrier.stopped).toHaveLength(3));
    await t.call.say('It is about a book design project.');
    expect(t.notices()[2]).toEqual([]);
    expect(t.carrier.stopped).toHaveLength(3);
    expect(t.carrierChanges()).toHaveLength(1);

    // A second stop phrase while the first is unconfirmed: no acknowledgement, no new state change.
    await t.call.say('I said stop recording.');
    expect(t.spoken().join('|')).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(await t.home.recordingAudit()).toHaveLength(1);

    // The end of the call is one last try; it fails too, and that is reported.
    await t.call.hangUp();
    expect(t.carrier.stopped).toHaveLength(4);
    expect(t.carrierChanges().map((c) => c.carrier)).toEqual(['unconfirmed', 'never_confirmed']);
    expect((await t.home.carrierAudit()).map((row) => row.to_value)).toEqual(['unconfirmed', 'never_confirmed']);
    expect(t.spoken().join('|')).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(t.notices().flat()).not.toContain(STOP_NOTICES.caller_request);
    expect(JSON.stringify(t.wired.sessions.facts(SESSION)?.turns)).not.toContain('book design');
  });

  it('a call that ends before the next try: the end tries at once, and a success there is confirmed', async () => {
    const t = await stopUnconfirmed({ failStops: 1 }, [60_000]);
    expect(t.carrier.stopped).toHaveLength(1);
    await t.call.say('It is about a book design project.');
    expect(t.carrier.stopped).toHaveLength(1);

    await t.call.hangUp();
    // The waiting try was cancelled and made at once; it succeeded, so the stop is confirmed and no
    // acknowledgement is due on a call that is over.
    expect(t.carrier.stopped).toHaveLength(2);
    expect(t.carrierChanges().map((c) => c.carrier)).toEqual(['unconfirmed', 'confirmed']);
    expect((await t.home.carrierAudit()).map((row) => row.to_value)).toEqual(['unconfirmed', 'confirmed']);
    expect(t.spoken().join('|')).not.toContain(STOP_ACKNOWLEDGEMENT);
    expect(t.notices().flat()).not.toContain(STOP_NOTICES.caller_request);
    expect(JSON.stringify(t.wired.sessions.facts(SESSION)?.turns)).not.toContain('book design');
  });
});
