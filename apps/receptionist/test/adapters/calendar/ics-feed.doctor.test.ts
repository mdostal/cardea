// J3.26: `cardea doctor` calendar check works offline (no network call) and reports a missing
// secret as a failed check with a fix line.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID, ICS_FEED_SECRET_NAME } from '../../../src/adapters/calendar/ics-feed/index.js';
import { initInstance } from '../../../src/core/init.js';
import { createAdapterMechanism, instanceServices } from '../../../src/core/main.js';
import type { HomePath } from '../../../src/home/resolve.js';
import type { Slug } from '../../../src/store/slug.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('calendar.ics-feed offline doctor (J3.26)', () => {
  it('doctor works offline', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-cal-doc-')) as HomePath;
    scratch.push(home);
    const slug = 'desk' as Slug;
    const mechanism = createAdapterMechanism();
    const services = instanceServices(process.env, mechanism);
    await initInstance(home, {
      slug,
      brand: 'Example Desk',
      blurb: 'Screens calls and meetings',
    });
    await services.setAdapter(
      home,
      { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings: {} },
      { via: 'cli', actor: 'operator' },
    );

    // Replace global fetch with one that throws to prove doctor makes no network call.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('network must not be called during doctor');
    }) as typeof globalThis.fetch;

    try {
      const findings = await mechanism.doctor(home);
      const calFindings = findings.filter((f) => f.adapter === CALENDAR_ICS_FEED_ID);
      expect(calFindings.length).toBeGreaterThan(0);
      const missingSecret = calFindings.find((f) => f.level === 'fail' && f.message.includes(ICS_FEED_SECRET_NAME));
      expect(missingSecret).toBeDefined();
      expect(missingSecret?.fix).toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
