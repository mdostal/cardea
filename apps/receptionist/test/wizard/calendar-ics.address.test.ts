// J3.131: the calendar wizard step asks for the address invitations are sent to and stores it;
// `select: attendee` with no address causes `cardea doctor` to fail and name the command that fixes it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { initInstance } from '../../src/core/init.js';
import { createAdapterMechanism, instanceServices } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { meetingsOf } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import type { Slug } from '../../src/store/slug.js';
import { type CalendarWizardPrompter, runCalendarIcsWizardStep } from '../../src/wizard/steps/calendar.js';
import { startFakeCalendarServer } from '../support/fake-calendar.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('calendar wizard invitation address (J3.131)', () => {
  it('the wizard alone is enough to find an invitation', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-cal-addr-')) as HomePath;
    scratch.push(home);
    const slug = 'desk' as Slug;
    const mechanism = createAdapterMechanism();
    const services = instanceServices(process.env, mechanism);
    await initInstance(home, {
      slug,
      brand: 'Example Desk',
      blurb: 'Screens calls and meetings',
    });

    // 1. With calendar adapter set and select: attendee (default) but no invite_address, doctor fails and names the fix command.
    await services.setAdapter(
      home,
      { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings: {} },
      { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
    );
    const beforeFindings = await mechanism.doctor(home);
    const missingAddress = beforeFindings.find(
      (f) => f.adapter === CALENDAR_ICS_FEED_ID && f.level === 'fail' && f.message.includes('invite_address'),
    );
    expect(missingAddress).toBeDefined();
    expect(missingAddress?.fix).toContain('meetings.invite_address');

    // 2. Running the wizard step asks for the address and stores it.
    const server = await startFakeCalendarServer();
    try {
      const prompter: CalendarWizardPrompter = {
        secret: async () => server.url,
        text: async () => 'invitations@example.com',
        confirm: async () => true,
        select: async () => 'attendee' as never,
      };
      await runCalendarIcsWizardStep({
        slug,
        prompter,
        storeSecret: async () => {},
        applyAdapter: async (settings) => {
          await services.setAdapter(
            home,
            { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
        },
        applySetting: async (key, value) => {
          const applied = await services.setSetting(
            home,
            { slug, key, value },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
          expect(applied.ok).toBe(true);
        },
        fetchImpl: server.fetchImpl,
      });

      const show = await receptionistSettings(home, slug);
      expect(show.ok).toBe(true);
      if (show.ok) {
        const meetings = meetingsOf(show.settings.document);
        expect(meetings.invite_address).toBe('invitations@example.com');
        expect(meetings.select).toBe('attendee');
      }

      // Doctor no longer reports missing invite_address.
      const afterFindings = await mechanism.doctor(home);
      const stillMissing = afterFindings.find(
        (f) => f.adapter === CALENDAR_ICS_FEED_ID && f.level === 'fail' && f.message.includes('invite_address'),
      );
      expect(stillMissing).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});
