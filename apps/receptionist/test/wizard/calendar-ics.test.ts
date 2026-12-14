// J3.24: `settings.adapter` for `calendar` over API/MCP creates a pending approval without changing
// the adapter; the terminal wizard sets the adapter, stores the address as a secret, and refuses a
// private address until confirmed at the prompt.
import { expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { operations } from '../../src/operations/index.js';
import { settingsAdapterOperation } from '../../src/operations/ops/settings.js';
import { CALENDAR_WIZARD, calendarRig, feedReplies, SLUG } from './calendar-support.js';
import { secretsEnv } from './setup-support.js';

it('set up in the terminal only', async () => {
  const rig = await calendarRig();
  try {
    const { setup, server } = rig;
    const calendar = async () => (await setup.settings(SLUG)).adapters as Record<string, { id: string } | null>;

    // API and MCP calls to `settings.adapter` for `calendar` create a pending approval and leave the adapter unchanged.
    const approvals = createTerminalApprovals({ home: setup.home, ops: operations, services: setup.services });
    const input = { slug: SLUG, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID };
    for (const surface of ['api', 'mcp'] as const) {
      const result = await gateApprovalRequired({ op: settingsAdapterOperation, input, surface, approvals });
      expect(result.gated).toBe(true);
      if (result.gated) expect(result.payload.data.pending_approval.id).toBeTruthy();
    }
    expect((await calendar()).calendar).toBeNull();

    // A private or loopback address is refused when it is not confirmed.
    const refused = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(server.url), [true, false]);
    expect(refused.err).toMatch(/private or loopback host/);
    expect(secretsEnv(setup.home)).not.toContain(server.url);
    expect((await calendar()).calendar).toBeNull();

    // Confirmed in the terminal, the secret is stored and the adapter is set.
    const confirmed = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(server.url));
    expect(confirmed.err).toBe('');
    expect(secretsEnv(setup.home)).toContain(server.url);
    expect((await calendar()).calendar?.id).toBe(CALENDAR_ICS_FEED_ID);
  } finally {
    await rig.close();
  }
}, 60_000);
