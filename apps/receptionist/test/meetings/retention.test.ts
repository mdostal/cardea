// J3.40: a meeting is kept for `meetings.keep_days`, its link and digits only until it is over, and a
// joiner's secrets until the joiner is removed.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDataHandling } from '../../src/core/data-handling.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { backupReceptionist } from '../../src/lifecycle/backup-restore.js';
import { createSettingsServices } from '../../src/settings/service.js';
import {
  DIGITS,
  LINK,
  LINK_JOINER,
  MARKER,
  type MeetingsHome,
  meetingsHome,
  NUMBER,
  OTHER_SLUG,
  TYPED_KEY,
} from '../operations/meetings-home.js';
import { slug } from '../store/fixtures.js';
import { readSecretsEnv } from '../support/adapter-home.js';
import { SLUG } from '../support/fake-providers.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DAY = 86_400_000;
const target = { link: LINK, dialIn: { e164: NUMBER, digits: DIGITS } };

describe('how long a meeting is kept (J3.40)', () => {
  it('kept for a bounded time', async () => {
    h = await meetingsHome();
    const now = Date.parse('2027-03-02T12:00:00.000Z');
    const meeting = (uid: string, endedAgo: number) => {
      const times = {
        startsAt: new Date(now - endedAgo - 60_000).toISOString(),
        endsAt: new Date(now - endedAgo).toISOString(),
      };
      return h?.hold({
        eventUid: `${uid}@example.com`,
        originalStart: times.startsAt,
        ...times,
        target,
      }) as Promise<string>;
    };
    await meeting('old', 31 * DAY);
    await meeting('older', 90 * DAY);
    const recent = await meeting('recent', 29 * DAY);
    const justEnded = await meeting('just-ended', 60_000);
    const coming = await meeting('coming', -DAY);
    const targets = () => h?.withStore((_m, store) => store.all('select meeting_id, link from meeting_targets'));
    await h.withStore(async (meetings) => {
      await meetings.move(justEnded, 'scheduled', { reason: 'operator' });
      await meetings.move(justEnded, 'joining', {});
      await meetings.move(justEnded, 'in_meeting', {});
      await meetings.move(justEnded, 'ended', { reason: 'ended' });
      expect(await meetings.target(justEnded)).toBeUndefined();
      expect(await meetings.target(coming)).toEqual(target);
    });

    const mechanism = createAdapterMechanism({ env: {} });
    const settings = createSettingsServices({ registry: mechanism.registry });
    const by = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
    const change = { slug: slug(SLUG), key: 'meetings.keep_days', value: '30' };
    expect(await settings.setSetting(h.home, change, by)).toMatchObject({ ok: true });
    const data = await openDataHandling({ ...mechanism, now: () => new Date(now) }, h.home, slug(SLUG));
    const report = await data.retention({ dryRun: false }, { actor: 'system', via: 'cli' });
    await data.close();
    expect(report.meetings).toEqual({ keep_days: 30, deleted: 2 });
    const left = await h.withStore(async (meetings) => (await meetings.list(50)).map(({ id }) => id));
    expect(left).toEqual([coming, justEnded, recent]);

    // The copy a backup makes has the meetings and no way into any of them.
    expect(await targets()).not.toEqual([]);
    const made = await backupReceptionist(h.home, { slug: slug(SLUG), to: join(h.scratch, 'backups'), via: 'cli' });
    if (!made.ok) throw new Error(made.reason);
    const bytes = readdirSync(made.backupDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString('latin1'))
      .join('');
    expect(bytes).toContain(coming);
    for (const text of [MARKER, DIGITS]) expect(bytes).not.toContain(text);
    expect(await targets()).not.toEqual([]);

    // Removing a joiner deletes its secrets in this receptionist and in no other.
    await h.addJoiner();
    await h.addJoiner(LINK_JOINER, OTHER_SLUG);
    const holders = () =>
      readSecretsEnv(h?.home ?? '')
        .split('\n')
        .filter((line) => line.includes(TYPED_KEY));
    expect(holders()).toHaveLength(2);
    await h.must(['meetings', 'joiners', 'remove', SLUG, LINK_JOINER, '--yes']);
    expect(holders()).toHaveLength(1);
    expect(holders()[0]?.toLowerCase()).toContain('second');
  });
});
