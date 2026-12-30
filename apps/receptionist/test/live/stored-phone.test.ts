// PANT-2311: a call on the stored phone path of the running service is live for the operator. The
// call arrives from a fake carrier at the service `cardea start` runs, the model is scripted, and
// everything is read back through the running service's operator API.
import { afterEach, describe, expect, it } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { FORWARD_NUMBER, SLUG } from '../support/fake-providers.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const LINES = ['Hello, my name is Riley Sample.', 'I am calling from Example Publishing.'];
const reply = (say: string) => ({ say, action: null });

describe('live events on the stored phone path', () => {
  it('a call shows up live and its events are stored, for its own receptionist only', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    h.script([reply('Thank you, Riley.'), reply('And what is the call about?')]);
    expect(await phone.live()).toEqual([]);

    const call = await carrier.call();
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    await sayAll(relay, LINES);

    const [live, ...more] = await phone.live();
    expect(more).toEqual([]);
    expect(live).toMatchObject({
      channel: { id: 'channel.phone-twilio', kind: 'live' },
      runtime_id: 'voice_runtime.carrier_speech',
      takeover_mode: 'model',
      recording_state: 'recording',
    });
    const id = live?.session_id ?? '';

    const during = await phone.events(id);
    expect(during.source).toBe('live');
    expect(during.events.map((e) => e.type)).toEqual([
      'session.started',
      'character.state',
      'media.available',
      'reply.spoken',
      'character.state',
      'turn.heard',
      'character.state',
      'reply.spoken',
      'character.state',
      'turn.heard',
      'character.state',
      'reply.spoken',
      'character.state',
    ]);
    expect(during.events[0]?.data).toMatchObject({ mode: 'screen', modelId: 'llm.openai' });
    expect(during.events[0]?.data.rulesHash).toMatch(/^[0-9a-f]{64}$/);
    for (const said of [...LINES, 'Thank you, Riley.', 'And what is the call about?']) {
      expect(during.text).toContain(said);
      // What was said is marked text, never in an event's own data.
      expect(JSON.stringify(during.events)).not.toContain(said);
    }

    // Another receptionist of the same install sees neither the call nor its events, and cannot stop it.
    expect(await phone.live(OTHER_SLUG)).toEqual([]);
    expect((await phone.events(id, OTHER_SLUG)).events).toEqual([]);
    await phone.confirmed('calls.recording.stop', { slug: OTHER_SLUG, session_id: id });
    expect((await phone.live())[0]?.recording_state).toBe('recording');

    await call.hangUp();
    await until(async () => (await phone?.live())?.length === 0);
    // The call is stored with its events, as `cardea calls events` reads them from another process.
    let printed = { out: '', err: '' };
    await until(async () => {
      printed = await h.run(['calls', 'events', SLUG, id, '--json']);
      return printed.err === '';
    });
    const stored = JSON.parse(printed.out) as { source: string; events: { type: string; data: object }[] };
    expect(stored.source).toBe('store');
    expect(stored.events.map((e) => e.type)).toEqual([
      'session.started',
      'character.state',
      'media.available',
      'reply.spoken',
      'character.state',
      'turn.heard',
      'character.state',
      'reply.spoken',
      'character.state',
      'turn.heard',
      'character.state',
      'reply.spoken',
      'character.state',
      'runtime.signal',
      'character.state',
      'message.taken',
      'usage.recorded',
      'action.decided',
      'session.ended',
    ]);
    expect(stored.events.at(-1)?.data).toMatchObject({ outcome: 'message_taken', turns: 2 });
    expect(printed.out).not.toContain(FAKE_CALLER);
  });

  it('a phone that greets nobody has no opening line among its events', async () => {
    phone = await livePhone({
      answers: { 'recording.audio_default': false, 'voice_runtime.carrier_speech.greetingMode': 'silent' },
    });
    phone.h.script([reply('Thank you, Riley.')]);
    const call = await phone.carrier.call();
    const relay = await call.connect();
    await sayAll(relay, [LINES[0] as string]);
    const id = (await phone.live())[0]?.session_id ?? '';
    const { events } = await phone.events(id);
    expect(events.map((e) => [e.type, e.type === 'character.state' ? e.data.state : e.data.turn])).toEqual([
      ['session.started', undefined],
      ['character.state', 'idle'],
      ['media.available', undefined],
      ['turn.heard', 1],
      ['character.state', 'thinking'],
      ['reply.spoken', 1],
      ['character.state', 'speaking'],
    ]);
    await call.hangUp();
  });

  it('a recording stop reaches the live list, and nothing said after it is stored', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    h.script([reply('Of course.'), reply('Go ahead.'), reply('Noted.')]);
    const call = await carrier.call();
    const relay = await call.connect();
    await sayAll(relay, ['Please stop recording.']);
    expect(JSON.stringify(relay.texts())).toContain(STOP_ACKNOWLEDGEMENT);
    const [live] = await phone.live();
    expect(live?.recording_state).toBe('stopped');
    const id = live?.session_id ?? '';
    await sayAll(relay, ['This stays between us.']);
    const during = await phone.events(id);
    expect(during.events.filter((e) => !e.stored).map((e) => e.type)).toEqual([
      'reply.spoken',
      'turn.heard',
      'reply.spoken',
    ]);

    for (const event of during.events.filter((e) => e.type === 'character.state')) {
      expect(event.stored).toBe(true);
      expect(Object.keys(event.data)).toEqual(['state']);
    }
    await call.hangUp();
    let out = '';
    await until(async () => {
      const printed = await h.run(['calls', 'events', SLUG, id, '--json']);
      out = printed.out;
      return printed.err === '';
    });
    expect(out).toContain('Please stop recording.');
    expect(out).not.toContain('This stays between us.');
    expect(out).not.toContain('Go ahead.');
  });

  it('the operator stops the recording of a live call through the running service', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    h.script([reply('Hello.'), reply('Yes.')]);
    const call = await carrier.call();
    const relay = await call.connect();
    await sayAll(relay, ['Hello there.']);
    const id = (await phone.live())[0]?.session_id ?? '';
    const stopped = await phone.confirmed('calls.recording.stop', { slug: SLUG, session_id: id });
    expect(stopped.status).toBe(200);
    expect((await phone.live())[0]?.recording_state).toBe('stopped');
    await call.hangUp();
  });

  it('a forward and the message after it failed are both live, and both end', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    h.script([
      {
        say: 'I will put you through.',
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'the book design proofs' },
        action: { type: 'forward', targetId: 'operator' },
      },
    ]);
    const call = await carrier.call();
    const relay = await call.connect();
    relay.say('I am Riley Sample from Example Publishing, it is about the book design proofs.');
    await waitFor(() => relay.handoff() !== undefined && !relay.isOpen());
    const id = (await phone.live())[0]?.session_id ?? '';
    await call.sessionEnded();
    expect((await phone.events(id)).events.at(-1)).toMatchObject({
      type: 'forward.attempted',
      data: { targetId: 'operator', mode: 'cold', by: 'model' },
    });

    h.script([
      { say: 'I will pass that on.', action: { type: 'take_message', message: { note: 'Please call back.' } } },
    ]);
    await call.operator({ kind: 'unreached', status: 'no-answer' });
    expect((await phone.events(id)).events.at(-1)).toMatchObject({
      type: 'forward.result',
      data: { targetId: 'operator', reached: 'no', failed: false },
    });
    const again = await call.connect();
    await until(async () => (await phone?.live())?.length === 2);
    again.say('Please call back.');
    await waitFor(() => !again.isOpen());
    await until(async () => (await phone?.live())?.length === 0);

    const last = (await phone.events(id)).events.at(-1);
    expect(last).toMatchObject({ type: 'session.ended', data: { outcome: 'message_taken', why: 'forward_failed' } });
    expect(h.printed()).not.toContain(FORWARD_NUMBER);
  });

  it('an accepted forward ends the session, and the carrier recording with it', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    h.script([
      {
        say: 'One moment.',
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'the book design proofs' },
        action: { type: 'forward', targetId: 'operator' },
      },
    ]);
    const call = await carrier.call();
    const relay = await call.connect();
    relay.say('I am Riley Sample from Example Publishing, it is about the book design proofs.');
    await waitFor(() => relay.handoff() !== undefined && !relay.isOpen());
    const id = (await phone.live())[0]?.session_id ?? '';
    await call.sessionEnded();
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    await until(async () => (await phone?.live())?.length === 0);
    // The usage is the screening's: Twilio carried, heard and spoke it until the handoff, not the bridged
    // call after it (docs/usage.md).
    expect((await phone.events(id)).events.slice(-3)).toMatchObject([
      { type: 'forward.result', data: { targetId: 'operator', reached: 'yes' } },
      {
        type: 'usage.recorded',
        data: {
          items: [
            { capability: 'carrier', adapterId: 'channel.phone-twilio', unit: 'ms' },
            { capability: 'stt', adapterId: 'channel.phone-twilio', unit: 'ms' },
            { capability: 'tts', adapterId: 'channel.phone-twilio', unit: 'chars' },
          ],
        },
      },
      { type: 'session.ended', data: { outcome: 'forwarded', targetId: 'operator', reached: 'yes' } },
    ]);
    // The operator and the caller are talking now; that part is not recorded (docs/recording.md).
    expect(h.twilio.calls('recording.start')).toHaveLength(1);
    expect(h.twilio.calls('recording.update')).toHaveLength(1);
    await call.bridgedCallEnds();
  });
});
