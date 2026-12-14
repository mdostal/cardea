// J3.24: `settings.adapter` for `calendar` over API/MCP creates a pending approval without changing
// the adapter; the terminal wizard sets the adapter, stores the address as a secret, and refuses a
// private address until confirmed at the prompt.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Secret } from '@cardea/conversation';
import { afterAll, describe, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID, ICS_FEED_SECRET_NAME } from '../../src/adapters/calendar/ics-feed/index.js';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { initInstance } from '../../src/core/init.js';
import { createAdapterMechanism, instanceServices } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationRegistry } from '../../src/operations/index.js';
import { settingsAdapterOperation } from '../../src/operations/ops/settings.js';
import { receptionistSettings } from '../../src/settings/service.js';
import type { Slug } from '../../src/store/slug.js';
import { type CalendarWizardPrompter, runCalendarIcsWizardStep } from '../../src/wizard/steps/calendar.js';
import { startFakeCalendarServer } from '../support/fake-calendar.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function makeHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-cal-wiz-'));
  scratch.push(dir);
  return dir as HomePath;
}

describe('calendar.ics-feed terminal setup (J3.24)', () => {
  it('set up in the terminal only', async () => {
    const home = makeHome();
    const slug = 'desk' as Slug;
    const mechanism = createAdapterMechanism();
    const services = instanceServices(process.env, mechanism);
    await initInstance(home, {
      slug,
      brand: 'Example Desk',
      blurb: 'Screens calls and meetings',
    });

    // API and MCP calls to `settings.adapter` for `calendar` create a pending approval and leave adapter unchanged.
    const approvals = createTerminalApprovals({ home, ops: createOperationRegistry(), services });
    const input = { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID };

    const apiResult = await gateApprovalRequired({
      op: settingsAdapterOperation,
      input,
      surface: 'api',
      approvals,
    });
    expect(apiResult.gated).toBe(true);
    if (apiResult.gated) expect(apiResult.payload.data.pending_approval.id).toBeTruthy();

    const mcpResult = await gateApprovalRequired({
      op: settingsAdapterOperation,
      input,
      surface: 'mcp',
      approvals,
    });
    expect(mcpResult.gated).toBe(true);
    if (mcpResult.gated) expect(mcpResult.payload.data.pending_approval.id).toBeTruthy();

    const beforeShow = await receptionistSettings(home, slug);
    expect(beforeShow.ok).toBe(true);
    if (beforeShow.ok) {
      expect(beforeShow.settings.document.adapters.calendar).toBeNull();
    }

    const server = await startFakeCalendarServer();
    try {
      const secrets = new Map<string, Secret>();
      const refusedPrompter: CalendarWizardPrompter = {
        secret: async () => server.url,
        text: async () => 'desk@example.com',
        confirm: async () => false,
        select: async () => 'attendee' as never,
      };
      // Private/loopback address is refused when not confirmed.
      await expect(
        runCalendarIcsWizardStep({
          slug,
          prompter: refusedPrompter,
          storeSecret: async (name, value) => void secrets.set(name, value),
          setAdapter: async () => {},
          setSetting: async () => {},
          fetchImpl: server.fetchImpl,
        }),
      ).rejects.toMatchObject({ name: 'CalendarReadError', reason: 'private_address' });
      expect(secrets.size).toBe(0);

      // When confirmed in the terminal, secret is stored and adapter is set.
      const confirmedPrompter: CalendarWizardPrompter = {
        secret: async () => server.url,
        text: async () => 'desk@example.com',
        confirm: async () => true,
        select: async () => 'attendee' as never,
      };
      const result = await runCalendarIcsWizardStep({
        slug,
        prompter: confirmedPrompter,
        storeSecret: async (name, value) => void secrets.set(name, value),
        setAdapter: async (settings) => {
          const applied = await services.setAdapter(
            home,
            { slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
          expect(applied.ok).toBe(true);
        },
        setSetting: async (key, value) => {
          const applied = await services.setSetting(
            home,
            { slug, key, value },
            { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
          );
          expect(applied.ok).toBe(true);
        },
        fetchImpl: server.fetchImpl,
      });

      expect(result.adapter).toBe(CALENDAR_ICS_FEED_ID);
      expect(result.allowPrivate).toBe(true);
      expect(secrets.get(ICS_FEED_SECRET_NAME)?.reveal()).toBe(server.url);

      const afterShow = await receptionistSettings(home, slug);
      expect(afterShow.ok).toBe(true);
      if (afterShow.ok) {
        expect(afterShow.settings.document.adapters.calendar?.id).toBe(CALENDAR_ICS_FEED_ID);
      }
    } finally {
      await server.close();
    }
  });
});
