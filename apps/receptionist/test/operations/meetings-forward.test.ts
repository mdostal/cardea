// J3.132: only the running service joins and leaves meetings. `cardea meetings join` and `leave` run in
// a process of their own and ask it; with none running they say so and store nothing.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SLUG } from '../support/fake-providers.js';
import { LINK, MARKER, type MeetingsHome, meetingsHome } from './meetings-home.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('meetings from another process (J3.132)', () => {
  it('the command reaches the running service', async () => {
    h = await meetingsHome();
    await h.addJoiner();
    const file = join(h.scratch, 'way-in.txt');
    writeFileSync(file, `${LINK}\n`, { mode: 0o600 });
    const join_ = ['meetings', 'join', SLUG, '--from', file, '--yes'];

    const alone = await h.run(join_);
    expect(alone.exitCode).toBe(1);
    expect(alone.err).toContain('Cardea is not running');
    const aloneLeaving = await h.run(['meetings', 'leave', SLUG, 'meeting-1']);
    expect(aloneLeaving.exitCode).toBe(1);
    expect(aloneLeaving.err).toContain('Cardea is not running');
    expect(await h.states()).toEqual([]);
    expect(h.link.joinCalls).toBe(0);

    await h.start();
    const joined = await h.run([...join_, '--json']);
    expect(joined.err).toBe('');
    const { id, state } = JSON.parse(joined.out) as { id: string; state: string };
    expect(state).toBe('joining');
    await expect.poll(() => h?.link.media.length).toBe(1);
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);

    const left = await h.run(['meetings', 'leave', SLUG, id, '--json']);
    expect(left.err).toBe('');
    expect(JSON.parse(left.out)).toEqual({ id, state: 'ended', changed: true });
    expect(await h.states()).toEqual([['ended', 'operator']]);
    expect(h.printed()).not.toContain(MARKER);

    // The service's own refusal comes back in its words.
    const unknown = await h.run(['meetings', 'leave', SLUG, 'meeting-1']);
    expect(unknown.err).toContain('There is no such meeting');
  });
});
