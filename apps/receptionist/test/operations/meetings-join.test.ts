// J3.36: a meeting joined by hand goes through the invitation's parser, the number policy and the
// limits. What was typed is in no confirmation, command line, log line or answer.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { meetingContact } from '../../src/meetings/contact.js';
import { SLUG } from '../support/fake-providers.js';
import { DIGITS, LINK, MARKER, type MeetingsHome, meetingsHome, NUMBER } from './meetings-home.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('meetings.join (J3.36)', () => {
  it('a join by hand obeys the same limits', async () => {
    h = await meetingsHome();
    const service = await h.start();
    const wanted = { slug: SLUG, way_in: LINK };

    // No joiner yet: nothing to join with, and nothing is stored.
    const none = await service.confirmed('meetings.join', wanted);
    expect(none.status).toBe(400);
    expect(none.body.error.message).toContain('no way into it');
    await h.addJoiner();
    await h.addPhone();

    for (const way_in of ['Please join us at noon', 'https://zoom.us.example.com/j/00000000000', NUMBER, '']) {
      expect((await service.call('meetings.join', { slug: SLUG, way_in })).status, way_in).toBe(400);
    }
    const abroad = await service.confirmed('meetings.join', { slug: SLUG, way_in: `+442079460123,,${DIGITS}` });
    expect(abroad.body.error.message).toContain('may not call its number');
    expect(await h.states()).toEqual([]);

    // The confirmation names the platform, or the number; never the link or the digits.
    const asked = await service.call('meetings.join', wanted);
    expect(asked.status).toBe(409);
    expect(asked.body.error.message).toContain('by a Zoom link');
    expect(JSON.stringify(asked.body)).not.toContain(MARKER);
    const call = await service.call('meetings.join', { slug: SLUG, way_in: `${NUMBER},,${DIGITS}` });
    expect(call.body.error.message).toContain(`by the number ${NUMBER}. It says it is an AI assistant. Calling`);
    expect(JSON.stringify(call.body)).not.toContain(DIGITS);
    expect(h.link.joinCalls + h.dial.joinCalls).toBe(0);

    // Typed at the prompt, so it is on no command line; the question shown after it names the platform.
    const questions: string[] = [];
    const typed = await h.run(['meetings', 'join', SLUG, '--json'], {
      isTerminal: true,
      ask: async (question) => {
        questions.push(question);
        return question.startsWith('The meeting link') ? LINK : 'yes';
      },
      confirm: true,
    });
    expect(typed.err).toBe('');
    expect(questions).toHaveLength(1);
    const { id } = JSON.parse(typed.out) as { id: string };
    await expect.poll(() => h?.link.media.length).toBe(1);
    expect(h.link.joinCalls).toBe(1);
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);

    // One meeting at a time.
    const busy = await service.confirmed('meetings.join', wanted);
    expect(busy.body.error.message).toContain('in another meeting');
    expect(h.link.joinCalls).toBe(1);
    expect((await service.call('meetings.leave', { slug: SLUG, id })).status).toBe(200);

    // The conversation is a call record of its own, under the contact of the link.
    const { calls } = (await service.call('calls.list', { slug: SLUG })).body.data;
    expect(calls).toMatchObject([{ path: 'meeting', meeting_id: id, leave_reason: 'operator' }]);
    expect(calls[0].channel_id).toBe('channel.test-meet');
    const contacts = await h.withStore(async (_meetings, store) => ({
      stored: await store.all<{ contact_id: string }>('select contact_id from calls'),
      salt: (await store.get<{ value: string }>("select value from meta where key = 'contact_salt'"))?.value ?? '',
    }));
    const { contactId } = meetingContact(contacts.salt, { manual: { link: LINK } });
    expect(contacts.stored).toEqual([{ contact_id: contactId }]);

    // By its number: the phone channel dials it. Then the day is full.
    const file = join(h.scratch, 'way-in.txt');
    writeFileSync(file, `${NUMBER},,${DIGITS}`, { mode: 0o600 });
    const dialled = JSON.parse((await h.must(['meetings', 'join', SLUG, '--from', file, '--yes', '--json'])).out);
    await expect.poll(() => h?.dial.media.length).toBe(1);
    expect((await service.call('meetings.leave', { slug: SLUG, id: dialled.id })).body.data.state).toBe('ended');
    await h.run(['settings', 'set', SLUG, 'meetings.max_joins_per_day', '2'], { confirm: true });
    const full = await service.confirmed('meetings.join', wanted);
    expect(full.body.error.message).toContain('as many meetings that day');

    expect((await h.audit()).map((row) => row.reason)).toEqual(['join', 'leave', 'join', 'leave']);
    expect(await h.states()).toHaveLength(2);
    for (const text of [MARKER, DIGITS]) expect(h.printed()).not.toContain(text);
  });
});
