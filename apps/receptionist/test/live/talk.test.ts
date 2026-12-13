// PANT-2396: the Talk page's operations against the service `cardea start` runs, over its real HTTP
// listener. The operator plays the caller; the receptionist is the stored one with a scripted model.
import { afterEach, describe, expect, it } from 'vitest';
import { readOperatorToken } from '../../src/home/token.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { signInBrowser } from '../support/browser-session.js';
import { FORWARD_LABEL, FORWARD_NUMBER, fakeInstall, SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, OTHER_SLUG, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});
async function service(): Promise<LivePhone> {
  phone = await livePhone();
  return phone;
}

const reply = (say: string) => ({ say, action: null });

async function startTalk(p: LivePhone, slug = SLUG) {
  const started = await p.api('talk.start', { slug });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return { id: started.body.data.session_id as string, opening: JSON.stringify(started.body.untrusted) };
}

describe('a typed test conversation in the running service', () => {
  it('runs from a paired browser, shows live with its opening line and is stored as a call', async () => {
    const p = await service();
    const browser = await signInBrowser(p);
    p.h.script([reply('Thank you, Riley.')]);

    const started = await browser.call('talk.start', { slug: SLUG });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const id = started.body.data.session_id as string;
    expect(await p.live()).toMatchObject([
      { session_id: id, channel: { id: 'channel.local', kind: 'message' }, controls: ['stop_recording'] },
    ]);

    const said = await browser.call('talk.say', { session_id: id, text: 'Hello, this is Riley Sample.' });
    expect(said.body.data.outcome).toBeNull();
    expect(JSON.stringify(said.body.data)).not.toContain('Riley');
    expect(JSON.stringify(said.body.untrusted)).toContain('Thank you, Riley.');

    const during = await p.events(id);
    expect(during.events.map((e) => [e.type, e.data.turn])).toEqual([
      ['session.started', undefined],
      ['reply.spoken', 0],
      ['turn.heard', 1],
      ['reply.spoken', 1],
    ]);
    // The opening line the operation returned is the one in the transcript.
    const greeting = JSON.stringify(started.body.untrusted).match(/"(Hello[^"]+|[^"]{30,})"/)?.[1] ?? 'no greeting';
    expect(during.text).toContain(greeting);

    const ended = await browser.call('talk.end', { session_id: id });
    expect(ended.body.data.outcome).toEqual({ kind: 'ended', why: 'caller_hung_up' });
    expect(await p.live()).toEqual([]);
    const { calls } = (await browser.call('calls.list', { slug: SLUG })).body.data;
    expect(calls).toHaveLength(1);
    expect((await browser.call('calls.show', { slug: SLUG, id })).status).toBe(200);
  });

  it('needs no phone and no public listener', async () => {
    // No public listener is asked for, so it would start only for a receptionist with a phone.
    const h = fakeInstall({ publicListener: false });
    try {
      const noPhone = {
        'reach.phone': false,
        'numbers.twilio.ACCOUNT_SID_FILE': undefined,
        'numbers.twilio.AUTH_TOKEN_FILE': undefined,
        'numbers.twilio.number_choice': undefined,
        'numbers.twilio.country': undefined,
        'numbers.twilio.area_code': undefined,
        'channel.phone-twilio.same_account_as_number': undefined,
        'phone.buy': undefined,
        'public_address.provider': undefined,
      };
      expect((await h.run(['init', '--answers', h.answersFile(noPhone)])).err).toBe('');
      expect((await h.run(['start'])).err).toBe('');
      const running = h.started[0];
      expect(running?.publicUrl).toBeUndefined();
      const headers = {
        authorization: `Bearer ${readOperatorToken(h.home).reveal()}`,
        'content-type': 'application/json',
      };
      const call = async (name: string, input: object) => {
        const url = `${running?.operatorUrl}/api/v1/operations/${name}`;
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) });
        const body = (await response.json()) as { data: Record<string, unknown> };
        expect(response.status, JSON.stringify(body)).toBe(200);
        return body.data;
      };
      h.script([reply('Thank you, Riley.')]);
      const { session_id } = await call('talk.start', { slug: SLUG });
      await call('talk.say', { session_id, text: 'Hello, this is Riley Sample.' });
      expect((await call('talk.end', { session_id })).outcome).toEqual({ kind: 'ended', why: 'caller_hung_up' });
      expect((await call('calls.list', { slug: SLUG })).calls).toHaveLength(1);
      expect(h.twilio.requests).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it('simulates a forward: nothing is dialled and the target is named by its label', async () => {
    const p = await service();
    p.h.script([
      {
        facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'a project starting in June' },
        say: 'One moment.',
        action: { type: 'forward', targetId: 'operator' },
      },
    ]);
    const { id } = await startTalk(p);
    const before = p.h.twilio.requests.length;
    const said = await p.api('talk.say', {
      session_id: id,
      text: 'I am Riley Sample from Example Publishing and I have a project starting in June.',
    });
    expect(said.body.data.outcome).toMatchObject({
      kind: 'forwarded',
      target_label: FORWARD_LABEL,
      mode: 'simulated',
    });
    expect(p.h.twilio.requests).toHaveLength(before);
    expect(JSON.stringify(said.body)).not.toContain(FORWARD_NUMBER);
  });

  it('keeps no text after a request to stop recording, and says so on the stream', async () => {
    const p = await service();
    p.h.script([reply('Thank you.'), reply('Of course.'), reply('Until when?')]);
    const { id } = await startTalk(p);
    await p.api('talk.say', { session_id: id, text: 'Hello.' });
    const stop = await p.api('talk.say', { session_id: id, text: 'Please stop recording.' });
    expect(JSON.stringify(stop.body.untrusted)).toContain(STOP_ACKNOWLEDGEMENT);
    await p.api('talk.say', { session_id: id, text: 'The secret fixture word is heliotrope.' });

    // Read from after the stop itself, as a page that reconnects does.
    const all = await p.events(id);
    const stopSeq = all.events.find((e) => e.type === 'recording.state')?.seq ?? 0;
    expect(stopSeq).toBeGreaterThan(0);
    const later = await p.api('calls.events', { slug: SLUG, session_id: id, after_seq: stopSeq, limit: 50 });
    const texts = later.body.data.events.filter((e: { type: string }) => /heard|spoken/.test(e.type));
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((e: { stored: boolean }) => e.stored === false)).toBe(true);

    await p.api('talk.end', { session_id: id });
    const stored = await p.h.run(['calls', 'show', SLUG, id, '--json']);
    expect(stored.out).not.toContain('heliotrope');
    const events = await p.h.run(['calls', 'events', SLUG, id, '--json']);
    expect(events.out).not.toContain('heliotrope');
  });

  it('keeps receptionists apart, names the fix for one with no model', async () => {
    const p = await service();
    const { id } = await startTalk(p);
    expect(await p.live(OTHER_SLUG)).toEqual([]);
    expect((await p.events(id, OTHER_SLUG)).events).toEqual([]);

    // The second receptionist was added with no model.
    const other = await p.api('talk.start', { slug: OTHER_SLUG });
    expect(other.status).toBe(400);
    expect(other.body.error.message).toMatch(/cannot take a conversation yet: its model .*Run the setup wizard/);
    const unknown = await p.api('talk.start', { slug: 'nobody' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.message).toMatch(/No receptionist nobody/);
    expect((await p.api('talk.voice', { slug: SLUG })).body.data.configured).toBe(false);
  });

  it('hangs up and stores an open conversation when the service stops', async () => {
    const p = await service();
    p.h.script([reply('Thank you, Riley.')]);
    const { id } = await startTalk(p);
    await p.api('talk.say', { session_id: id, text: 'Hello, this is Riley Sample.' });
    await p.h.started[0]?.close();
    await until(async () => (await p.h.run(['calls', 'show', SLUG, id])).err === '');
    const events = await p.h.run(['calls', 'events', SLUG, id, '--json']);
    expect(events.out).toContain('session.ended');
  });
});
