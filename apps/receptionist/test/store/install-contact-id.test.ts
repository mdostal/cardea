// S8.01 & S8.02: One contact identity per install (D58).
// - S8.01: one phone number calling two receptionists of one install gets the same contact id.
// - S8.02: two installs (two homes) give different contact ids for the same phone number.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createReceptionist, initInstance } from '../../src/core/init.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { openReceptionistStore } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug } from './fixtures.js';

const FAKE_CALLER = '+13035550123';

const homes: string[] = [];
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeHome(prefix: string): HomePath {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  homes.push(dir);
  return dir as HomePath;
}

describe('install-wide contact identity (S8.01, S8.02)', () => {
  it('S8.01: one phone number at two receptionists of one install gets the same contact id', async () => {
    const home = makeHome('cardea-s8-01-');
    await initInstance(home, { slug: slug('front'), brand: 'Example Front', blurb: 'Front desk' });
    await createReceptionist(home, { slug: slug('sales'), brand: 'Example Sales', blurb: 'Sales desk' });

    const sys = await openSystemStore(home);
    try {
      const front = await openReceptionistStore(home, slug('front'), sys);
      const sales = await openReceptionistStore(home, slug('sales'), sys);
      try {
        const saltFront = await ensureContactSalt(front);
        const saltSales = await ensureContactSalt(sales);
        expect(saltFront).toBe(sys.contactSalt);
        expect(saltSales).toBe(sys.contactSalt);

        const idFront = contactIdFor(saltFront, 'phone', FAKE_CALLER);
        const idSales = contactIdFor(saltSales, 'phone', FAKE_CALLER);
        expect(idFront).toBe(idSales);
      } finally {
        await front.close();
        await sales.close();
      }
    } finally {
      await sys.close();
    }
  });

  it('S8.02: two installs give different contact ids for the same phone number', async () => {
    const homeA = makeHome('cardea-s8-02-a-');
    const homeB = makeHome('cardea-s8-02-b-');
    await initInstance(homeA, { slug: slug('desk'), brand: 'Example A', blurb: 'Desk A' });
    await initInstance(homeB, { slug: slug('desk'), brand: 'Example B', blurb: 'Desk B' });

    const sysA = await openSystemStore(homeA);
    const sysB = await openSystemStore(homeB);
    try {
      const deskA = await openReceptionistStore(homeA, slug('desk'), sysA);
      const deskB = await openReceptionistStore(homeB, slug('desk'), sysB);
      try {
        const idA = contactIdFor(await ensureContactSalt(deskA), 'phone', FAKE_CALLER);
        const idB = contactIdFor(await ensureContactSalt(deskB), 'phone', FAKE_CALLER);
        expect(idA).not.toBe(idB);
      } finally {
        await deskA.close();
        await deskB.close();
      }
    } finally {
      await sysA.close();
      await sysB.close();
    }
  });
});
