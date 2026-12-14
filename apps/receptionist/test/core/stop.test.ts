// A service that stops lets go of its databases: the last connection to close folds the write-ahead log
// into the file. Until that happens, text that was deleted can still be read in the log.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

let h: FakeInstall | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('a service that stops', () => {
  it('leaves no write-ahead log behind, whatever was read through it', async () => {
    h = fakeInstall({ publicListener: false });
    const { home } = h;
    const logs = () =>
      [home, join(home, 'receptionists', SLUG)].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('-wal')));
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    await h.run(['start']);
    for (const argv of [['calls', 'list', SLUG], ['messages', 'list', SLUG], ['doctor']]) await h.run(argv);
    expect(logs().length).toBeGreaterThan(0);

    for (const service of h.started.splice(0)) await service.close();
    expect(logs()).toEqual([]);

    // What was closed is opened again when it is needed.
    expect((await h.run(['calls', 'list', SLUG])).err).toBe('');
  });
});
