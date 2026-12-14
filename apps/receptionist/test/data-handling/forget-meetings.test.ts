// J3.134: erasing a person by their address erases the meetings that address organised, with their
// links, and no other meeting. The audit row of it holds counts only.
import { describe, expect, it } from 'vitest';
import { createMeetingStore } from '../../src/meetings/store.js';
import { hold, LINK, occurrence } from '../meetings/store-rig.js';
import { bytesUnder, rig, rows } from './support.js';

const GONE = 'riley@example.com';
const STAYS = 'someone-else@example.com';

describe('contacts.forget and meetings (J3.134)', () => {
  it('an organiser can be erased', async () => {
    const r = await rig();
    const meetings = createMeetingStore(r.store);
    const put = (uid: string, organiser: string, title: string) =>
      meetings.put(occurrence({ eventUid: uid, organiser, title, target: { link: `${LINK}${uid}` } }), hold);
    const one = await put('uid-a', GONE, 'Zirconquartz planning');
    await put('uid-b', GONE, 'Zirconquartz review');
    const other = await put('uid-c', STAYS, 'Another matter');

    // The preview counts them; a person the memory knows nothing about is found by their meetings.
    const erased = await r.cli(['contacts', 'forget', 'studio', '--email', GONE.toUpperCase(), '--json']);
    expect(erased.err).toBe('');
    expect(erased.asked.join(' ')).toContain('2 meeting(s) they organised');
    expect(JSON.parse(erased.out).erased.meetings).toBe(2);

    expect((await meetings.list(50)).map(({ id }) => id)).toEqual([other.id]);
    expect(await meetings.target(one.id)).toBeUndefined();
    expect(await meetings.target(other.id)).toEqual({ link: `${LINK}uid-c` });
    expect(await rows(r, 'meeting_targets')).toBe(1);
    expect(await rows(r, 'meeting_states')).toBe(1);

    const audit = await r.store.all<Record<string, unknown>>("select * from audit_log where kind = 'contact_erased'");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).toContain('"meetings\\":2');
    expect(JSON.stringify(audit)).not.toMatch(/riley|example\.com|uid-|Zirconquartz/i);
    for (const file of bytesUnder(r.dir)) {
      expect(file.text.includes(GONE), file.path).toBe(false);
      expect(file.text.includes('Zirconquartz'), file.path).toBe(false);
    }
  });
});
