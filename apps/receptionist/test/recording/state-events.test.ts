// UI.59, and UI.56 and UI.57 through the running service: a stop by the caller, and a stop and a start
// by the operator, are each one `recording.state` event with its reason, on a call that arrives from a
// fake carrier at the service `cardea start` runs.
import { afterEach, describe, expect, it } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { SHORT_ANNOUNCEMENT } from '../../src/recording/wording.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const reply = (say: string) => ({ say, action: null });

async function talking() {
  phone = await livePhone();
  const p = phone;
  p.h.script([reply('One.'), reply('Two.'), reply('Three.'), reply('Four.')]);
  const call = await p.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await sayAll(relay, ['First thing.']);
  const id = (await p.live())[0]?.session_id ?? '';
  const states = async () =>
    (await p.events(id)).events.filter((e) => e.type === 'recording.state').map((e) => ({ ...e.data }));
  const show = async () => {
    let out = '';
    await until(async () => {
      const printed = await p.h.run(['calls', 'show', SLUG, id, '--json']);
      out = printed.out;
      return printed.err === '';
    });
    return JSON.parse(out).call as Record<string, unknown> & { transcript: { text: string }[] };
  };
  return { p, call, relay, id, input: { slug: SLUG, session_id: id }, states, show };
}

describe('recording.state in the running service (UI.59)', () => {
  it('state changes are events with a reason', async () => {
    const { p, call, relay, id, input, states, show } = await talking();
    await until(async () => p.h.twilio.calls('recording.start').length === 1);

    expect((await p.confirmed('calls.recording.stop', input)).status).toBe(200);
    expect(await states()).toEqual([{ from: 'recording', to: 'stopped', reason: 'operator' }]);
    await sayAll(relay, ['Second thing, off the record.']);
    const unkept = (await p.events(id)).events.filter((e) => !e.stored).map((e) => e.type);
    expect(unkept).toEqual(['turn.heard', 'reply.spoken']);

    // The start: the caller hears the announcement, then the carrier records again.
    const before = relay.texts().length;
    const started = await p.confirmed('calls.recording.start', input);
    expect(started.body.data).toEqual({ session_id: id, recording: 'recording' });
    expect(
      relay
        .texts()
        .slice(before)
        .map((t) => t.token),
    ).toEqual([SHORT_ANNOUNCEMENT]);
    expect(p.h.twilio.calls('recording.start')).toHaveLength(2);
    expect((await states()).at(-1)).toEqual({ from: 'stopped', to: 'recording', reason: 'operator' });
    await sayAll(relay, ['Third thing.']);
    expect((await p.events(id)).events.filter((e) => !e.stored)).toHaveLength(2);

    // The caller's stop ends it for the rest of the call.
    await sayAll(relay, ['Please stop recording.']);
    expect(relay.texts().at(-1)?.token ?? '').not.toBe('');
    expect(relay.texts().some((t) => t.token.includes(STOP_ACKNOWLEDGEMENT))).toBe(true);
    expect((await states()).at(-1)).toEqual({ from: 'recording', to: 'stopped', reason: 'caller_request' });
    expect(await states()).toHaveLength(3);
    const said = relay.texts().length;
    const refused = await p.confirmed('calls.recording.start', input);
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/^stopped_by_caller: /);
    expect(relay.texts()).toHaveLength(said);
    expect(p.h.twilio.calls('recording.start')).toHaveLength(2);
    await call.hangUp();

    const record = await show();
    expect(record).toMatchObject({ recording_state: 'stopped', recording_mode: 'audio' });
    expect(record.audio_recording_id).toBeTruthy();
    expect(record.more_audio_recording_ids).toHaveLength(1);
    const kept = record.transcript.map((turn) => turn.text);
    expect(kept).toEqual(expect.arrayContaining(['First thing.', 'Third thing.', 'Please stop recording.']));
    expect(kept).not.toContain('Second thing, off the record.');
    const events = await p.h.run(['calls', 'events', SLUG, id, '--json']);
    expect(events.out).toContain('Third thing.');
    expect(events.out).not.toContain('off the record');
  });

  it('a caller stop the carrier does not confirm is a warning, tried again, then acknowledged (PANT-2420)', async () => {
    const { p, call, relay, states, show } = await talking();
    await until(async () => p.h.twilio.calls('recording.start').length === 1);
    p.h.twilio.setError('recording.update', { status: 500 });

    await sayAll(relay, ['Please stop recording.']);
    await until(async () => (await states()).length === 2);
    expect(await states()).toEqual([
      { from: 'recording', to: 'stopped', reason: 'caller_request' },
      { from: 'stopped', to: 'stopped', reason: 'carrier_unconfirmed' },
    ]);
    expect(relay.texts().some((t) => t.token.includes(STOP_ACKNOWLEDGEMENT))).toBe(false);
    await sayAll(relay, ['Second thing, off the record.']);
    expect(relay.texts().some((t) => t.token.includes(STOP_ACKNOWLEDGEMENT))).toBe(false);

    // The carrier answers again; the next try confirms it, and the next reply carries the acknowledgement.
    // On a busy host the first 2 s retry may have already run while the error was set, so allow for the 5 s / 15 s retries.
    p.h.twilio.setError('recording.update', undefined);
    await until(async () => (await states()).some((s) => s.reason === 'carrier_confirmed'), 25_000);
    expect((await states()).at(-1)).toEqual({ from: 'stopped', to: 'stopped', reason: 'carrier_confirmed' });
    await sayAll(relay, ['Third thing.']);
    expect(relay.texts().filter((t) => t.token.includes(STOP_ACKNOWLEDGEMENT))).toHaveLength(1);
    await call.hangUp();

    expect((await states()).map((s) => s.reason)).not.toContain('carrier_never_confirmed');
    const kept = (await show()).transcript.map((turn) => turn.text);
    expect(kept).toContain('Please stop recording.');
    expect(kept).not.toContain('Second thing, off the record.');
    expect(kept).not.toContain('Third thing.');
  });

  it('a caller stop the carrier never confirms is reported when the call ends (PANT-2420)', async () => {
    const { p, call, relay, states, show } = await talking();
    await until(async () => p.h.twilio.calls('recording.start').length === 1);
    p.h.twilio.setError('recording.update', { status: 500 });
    await sayAll(relay, ['Please stop recording.']);
    await until(async () => (await states()).length === 2);
    await sayAll(relay, ['Second thing, off the record.']);
    await call.hangUp();
    await until(async () => (await states()).some((s) => s.reason === 'carrier_never_confirmed'), 25_000);
    expect((await states()).at(-1)).toEqual({ from: 'stopped', to: 'stopped', reason: 'carrier_never_confirmed' });
    expect(relay.texts().some((t) => t.token.includes(STOP_ACKNOWLEDGEMENT))).toBe(false);

    const kept = (await show()).transcript.map((turn) => turn.text);
    expect(kept).toContain('Please stop recording.');
    expect(kept).not.toContain('Second thing, off the record.');
  });

  it('a start reaches only a live call of its own receptionist; the CLI reaches it through the service, the public listener never', async () => {
    const { p, call, input, id } = await talking();
    await p.confirmed('calls.recording.stop', input);
    const crossed = await p.confirmed('calls.recording.start', { slug: OTHER_SLUG, session_id: id });
    expect(crossed.status).toBe(400);
    expect(crossed.body.error.message).toMatch(/^not_live: /);
    // The CLI is another process: it asks the running service, which holds the call (PANT-2787).
    const elsewhere = await p.h.run(['calls', 'recording-start', OTHER_SLUG, id, '--yes']);
    expect(elsewhere.exitCode).toBe(1);
    expect(elsewhere.err).toMatch(/not_live: /);
    const started = await p.h.run(['calls', 'recording-start', SLUG, id, '--yes']);
    expect(started.err).toBe('');
    expect(started.exitCode).toBe(0);
    await until(async () => (await p.live())[0]?.recording_state === 'recording');
    const stopped = await p.h.run(['calls', 'recording-stop', SLUG, id, '--yes']);
    expect(stopped.err).toBe('');
    expect(stopped.exitCode).toBe(0);
    const open = await fetch(`${p.publicUrl}/api/v1/operations/calls.recording.start`, {
      method: 'POST',
      headers: { authorization: `Bearer ${p.bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(open.status).toBe(404);
    expect((await p.live())[0]?.recording_state).toBe('stopped');
    await call.hangUp();
    expect((await p.confirmed('calls.recording.start', input)).body.error.message).toMatch(/^not_live: /);
  });
});
