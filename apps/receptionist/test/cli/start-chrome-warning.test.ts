// PANT-3268: `cardea start` warns when a ready receptionist joins meetings by browser and no Google
// Chrome Stable is found, so the first Meet join does not fail without a word. Fresh homes under TMPDIR.
import { describe, expect, it } from 'vitest';
import { MEET_BROWSER_ID } from '../../src/adapters/index.js';
import { formatStarted } from '../../src/cli/output.js';
import { chromeWarnings } from '../../src/core/start-warnings.js';
import type { ReceptionistStatus } from '../../src/operations/types.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { homeWith } from '../support/adapter-home.js';
import { slug } from '../store/fixtures.js';

const WARNING =
  'Warning: front-desk joins meetings by browser, and no Google Chrome was found. Run cardea setup chrome, or put google-chrome-stable on the PATH of the shell that starts Cardea, then restart it.';

async function joinsByBrowser(home: HomePath, name: string): Promise<void> {
  const file = await openReceptionistFile(home, slug(name));
  try {
    const { document } = await readSettings(file.store);
    const next = { ...document, meetings: { ...document.meetings, joiners: [{ id: MEET_BROWSER_ID, settings: {} }] } };
    await file.store.run(
      `insert into settings (singleton, document, updated_at) values (1, ?, ?)
       on conflict (singleton) do update set document = excluded.document, updated_at = excluded.updated_at`,
      [JSON.stringify(next), new Date().toISOString()],
    );
  } finally {
    await file.close();
  }
}

const ready = (...slugs: string[]): ReceptionistStatus[] =>
  slugs.map((s) => ({ slug: s, brand: 'Example Desk', state: 'ready' }));

describe('PANT-3268 cardea start warns about a browser joiner with no Chrome', () => {
  it('names each receptionist that joins by browser when Chrome is missing, and only those', async () => {
    const home = await homeWith('front-desk', 'back-office');
    await joinsByBrowser(home, 'front-desk');
    expect(await chromeWarnings(home, ready('front-desk', 'back-office'), () => undefined)).toEqual([WARNING]);
  });

  it('says nothing when Chrome is found, or when no receptionist joins by browser', async () => {
    const home = await homeWith('front-desk', 'back-office');
    expect(await chromeWarnings(home, ready('front-desk', 'back-office'), () => undefined)).toEqual([]);
    await joinsByBrowser(home, 'front-desk');
    expect(await chromeWarnings(home, ready('front-desk'), () => '/opt/google/chrome/chrome')).toEqual([]);
  });

  it('skips a receptionist that is not ready', async () => {
    const home = await homeWith('front-desk');
    await joinsByBrowser(home, 'front-desk');
    const blocked: ReceptionistStatus[] = [{ slug: 'front-desk', brand: 'Example Desk', state: 'blocked' }];
    expect(await chromeWarnings(home, blocked, () => undefined)).toEqual([]);
  });

  it('start prints the warning after the receptionists', () => {
    const out = formatStarted({
      operatorUrl: 'http://127.0.0.1:4100',
      receptionists: ready('front-desk'),
      warnings: [WARNING],
    });
    expect(out.trimEnd().split('\n').at(-1)).toBe(WARNING);
  });
});
