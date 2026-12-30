// S1.121: after the scripted setup, `cardea start` serves the receptionist from what is stored. A
// fake carrier calls the bought number over loopback, signing for the fake tunnel's address: a fit
// caller is forwarded to the stored operator number after the whisper accept, and a caller who is
// not a fit leaves a message that `cardea messages list` shows with its summary. Nothing in this
// run comes from a config file or an environment variable.
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { FakeCarrier, findAll, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import {
  CARRIER_TOKEN,
  type FakeInstall,
  FORWARD_LABEL,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
} from '../support/fake-providers.js';

const cleanups: Array<() => Promise<void> | void> = [];
let install: FakeInstall | undefined;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await install?.close();
  install = undefined;
});

/** The fixture's decisions, forwarding to the one target the wizard creates. */
async function decisions(name: string) {
  return (await fixtureDecisions(name)).map((decision) =>
    decision.action?.type === 'forward'
      ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
      : decision,
  );
}

interface CallRow {
  outcome: { kind: string; targetId?: string; reached?: string; why?: string };
  channel_id: string;
  runtime_id: string;
  recording_state: string;
  recording_mode: string | null;
}

describe('a call after the wizard (S1.121)', () => {
  it('fit caller forwarded; non-fit leaves a message', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    expect((await h.run(['start'])).err).toBe('');
    const service = h.started[0];
    expect(service?.publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // The carrier calls the address the number was bound to at start.
    const voiceUrl = String(h.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
    const transport = loopbackTransport(service?.publicUrl ?? '');
    cleanups.push(() => transport.close());
    const carrier = new FakeCarrier({ transport, routeId });
    expect(carrier.hookUrl('voice')).toBe(voiceUrl);

    // An unsigned call is refused on the wire.
    expect((await carrier.call({ send: { signature: null } })).answer.status).toBe(403);

    // A fit caller: screened, then forwarded to the stored number once the operator accepts.
    h.script(await decisions('fit-forward.convo.yaml'));
    const fit = await carrier.call();
    expect(fit.answer.status).toBe(200);
    const fitRelay = await fit.connect();
    for (const line of [
      'Hello, my name is Riley Sample.',
      'I am calling from Example Publishing.',
      'We have another phase of our current book design project, starting next month.',
    ]) {
      const before = fitRelay.texts().length;
      fitRelay.say(line);
      await waitFor(() => fitRelay.texts().length > before);
    }
    await waitFor(() => fitRelay.handoff() !== undefined && !fitRelay.isOpen());
    expect(fitRelay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'operator' });
    await fit.sessionEnded();
    expect(fit.dial?.number.text).toBe(FORWARD_NUMBER);
    const operator = await fit.operator({ kind: 'accept' });
    expect(operator.whisper?.twiml && findAll(operator.whisper.twiml, 'Gather')).toHaveLength(1);
    expect(operator.bridged).toBe(true);
    await fit.bridgedCallEnds();

    // A caller who is not a fit leaves a message.
    h.script(await decisions('no-fit-message.convo.yaml'));
    const other = await carrier.call();
    const otherRelay = await other.connect();
    for (const line of [
      'Hi, this is Jordan Example.',
      'I am with Example Retail, we sell garden furniture.',
      'I wanted to offer a supplier discount.',
    ]) {
      const before = otherRelay.texts().length;
      otherRelay.say(line);
      await waitFor(() => otherRelay.texts().length > before);
    }
    await waitFor(() => otherRelay.handoff() !== undefined && !otherRelay.isOpen());
    expect(otherRelay.handoff()).toEqual({ v: 1, kind: 'message' });
    await other.sessionEnded();

    // Both calls are stored in the receptionist's own file, under the path they arrived on.
    let calls: CallRow[] = [];
    for (let attempt = 0; attempt < 100 && calls.length < 2; attempt++) {
      const listedCalls = await h.run(['calls', 'list', SLUG, '--json']);
      expect(listedCalls.err).toBe('');
      calls = JSON.parse(listedCalls.out).calls as CallRow[];
      if (calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const kinds = calls.map((call) => call.outcome.kind).sort();
    expect(kinds).toEqual(['forwarded', 'message_taken']);
    const forwarded = calls.find((call) => call.outcome.kind === 'forwarded');
    expect(forwarded?.outcome).toMatchObject({ targetId: 'operator', reached: 'yes' });
    expect(forwarded?.channel_id).toBe('channel.phone-twilio');
    expect(forwarded?.runtime_id).toBe('voice_runtime.carrier_speech');
    // Recording was chosen in setup, so the stored default reached the phone path.
    expect(calls.map((call) => call.recording_state)).toEqual(['on', 'on']);
    // The carrier recorded both calls: asked over the same fake account, and nothing left this machine.
    expect(calls.map((call) => call.recording_mode)).toEqual(['audio', 'audio']);
    expect(h.twilio.calls('recording.start')).toHaveLength(2);
    expect(h.outbound).toEqual([]);

    // `cardea messages list` shows the message with its summary.
    const listed = await h.run(['messages', 'list', SLUG, '--json']);
    expect(listed.err).toBe('');
    const messages = JSON.parse(listed.out).messages as { summary: string; caller_name: string | null }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.caller_name).toBe('Jordan Example');
    expect(messages[0]?.summary.trim()).not.toBe('');
    const plain = await h.run(['messages', 'list', SLUG]);
    expect(plain.out).toContain('Jordan Example');

    // Nothing printed or logged holds a credential or the forward number; the label is what shows.
    const printed = h.printed();
    expect(printed).not.toContain(MODEL_KEY);
    expect(printed).not.toContain(CARRIER_TOKEN);
    expect(printed).not.toContain(FORWARD_NUMBER);
    expect(printed).not.toContain(FORWARD_NUMBER.slice(1));
    expect(FORWARD_LABEL).toBe('Studio desk');
  });
});
