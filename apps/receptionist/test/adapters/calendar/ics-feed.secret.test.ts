// J3.25: a feed address containing a marker string appears only in the secret store and in no log
// line, event, settings file, approval record or error message.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { CALENDAR_WIZARD, calendarRig, feedReplies, SLUG } from '../../wizard/calendar-support.js';
import { files, secretsEnv } from '../../wizard/setup-support.js';

it('the feed address is a secret', async () => {
  const marker = 'SECRET-FEED-TOKEN-774411';
  const rig = await calendarRig();
  try {
    const { setup, server } = rig;
    const address = `https://127.0.0.1:${server.port}/feed/${marker}`;
    const run = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(address));
    expect(run.code).toBe(0);

    // The marker is in the secret store, and in no other file, output, setting or audit row.
    expect(secretsEnv(setup.home)).toContain(marker);
    expect(files(setup.home).filter((rel) => readFileSync(join(setup.home, rel)).includes(marker))).toEqual([
      SECRETS_FILE,
    ]);
    const said = [run.out, run.err, ...run.prompter.shown, ...run.questions].join('\n');
    expect(said).not.toContain(marker);
    expect(JSON.stringify([await setup.settings(SLUG), await setup.audit(SLUG)])).not.toContain(marker);

    // A successful read: no marker in the result.
    const reader = createIcsFeedReader({
      getFeedUrl: async () => Secret.of(address),
      allowPrivate: true,
      fetchImpl: server.fetchImpl,
    });
    const week = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };
    expect(JSON.stringify(await reader.list(week, AbortSignal.timeout(5_000)))).not.toContain(marker);

    // A failed read: no marker in the error.
    server.setBehavior({ status: 500, body: `server error for ${marker}` });
    const caught: unknown = await reader.list(week, AbortSignal.timeout(5_000)).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(marker);

    // Doctor findings: no marker.
    expect(JSON.stringify(await setup.mechanism.doctor(setup.home))).not.toContain(marker);
  } finally {
    await rig.close();
  }
});
