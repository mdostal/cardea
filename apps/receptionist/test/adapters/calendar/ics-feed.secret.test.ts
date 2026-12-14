// J3.25: a feed address containing a marker string appears only in the secret store and in no log
// line, event, settings file, approval record or error message.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Secret } from '@cardea/conversation';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CALENDAR_ICS_FEED_ID,
  createIcsFeedReader,
  ICS_FEED_SECRET_NAME,
} from '../../../src/adapters/calendar/ics-feed/index.js';
import { initInstance } from '../../../src/core/init.js';
import { createAdapterMechanism, instanceServices } from '../../../src/core/main.js';
import type { HomePath } from '../../../src/home/resolve.js';
import type { Slug } from '../../../src/store/slug.js';
import { type CalendarWizardPrompter, runCalendarIcsWizardStep } from '../../../src/wizard/steps/calendar.js';
import { startFakeCalendarServer } from '../../support/fake-calendar.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('calendar.ics-feed secret hygiene (J3.25)', () => {
  it('the feed address is a secret', async () => {
    const marker = 'SECRET-FEED-TOKEN-774411';
    const server = await startFakeCalendarServer();
    const markedUrl = `https://127.0.0.1:${server.port}/feed/${marker}/calendar.ics`;
    const home = mkdtempSync(join(tmpdir(), 'cardea-cal-sec-')) as HomePath;
    scratch.push(home);

    try {
      const slug = 'desk' as Slug;
      const mechanism = createAdapterMechanism();
      const services = instanceServices(process.env, mechanism);
      await initInstance(home, {
        slug,
        brand: 'Example Desk',
        blurb: 'Screens calls and meetings',
      });

      const storedSecrets = new Map<string, Secret>();
      const prompter: CalendarWizardPrompter = {
        secret: async () => markedUrl,
        text: async () => 'desk@example.com',
        confirm: async () => true,
        select: async () => 'attendee' as never,
      };
      const wizResult = await runCalendarIcsWizardStep({
        slug,
        prompter,
        storeSecret: async (name, value) => void storedSecrets.set(name, value),
        applyAdapter: async (settings) => {
          await services.setAdapter(
            home,
            { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
        },
        applySetting: async (key, value) => {
          await services.setSetting(
            home,
            { slug, key, value },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
        },
        fetchImpl: server.fetchImpl,
      });

      // Marker is in the secret store...
      expect(storedSecrets.get(ICS_FEED_SECRET_NAME)?.reveal()).toContain(marker);
      // ...and NOT in wizard result or settings document.
      expect(JSON.stringify(wizResult)).not.toContain(marker);
      const settings = await services.showSettings(home, slug);
      expect(JSON.stringify(settings)).not.toContain(marker);

      // Successful read: no marker in result.
      const reader = createIcsFeedReader({
        getFeedUrl: async () => storedSecrets.get(ICS_FEED_SECRET_NAME),
        allowPrivate: true,
        fetchImpl: server.fetchImpl,
      });
      const okRead = await reader.list(
        { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
        AbortSignal.timeout(5_000),
      );
      expect(JSON.stringify(okRead)).not.toContain(marker);

      // Failed read: no marker in error message.
      server.setBehavior({ status: 500, body: `server error for ${marker}` });
      let caught: unknown;
      try {
        await reader.list(
          { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
          AbortSignal.timeout(5_000),
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).not.toContain(marker);

      // Doctor findings: no marker.
      const findings = await mechanism.doctor(home);
      expect(JSON.stringify(findings)).not.toContain(marker);
    } finally {
      await server.close();
    }
  });
});
