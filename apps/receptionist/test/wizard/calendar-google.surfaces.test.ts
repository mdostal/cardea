// J3.65: a client of the API or MCP can ask for this calendar, which waits for a person. Neither the
// asking nor the approving starts the grant: only the wizard at a terminal does.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CALENDAR_GOOGLE_ID } from '../../src/adapters/calendar/google/index.js';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { operations } from '../../src/operations/index.js';
import { settingsAdapterOperation, settingsWizardOperation } from '../../src/operations/ops/settings.js';
import type { Slug } from '../../src/store/slug.js';
import { CLIENT_ID, googleFields } from '../support/fake-google-calendar.js';
import { CALENDAR_WIZARD, DESK, SLUG } from './calendar-support.js';
import { type GoogleRig, googleRig } from './google-support.js';
import { plainAnswers, snapshot } from './setup-support.js';

let rig: GoogleRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

it('the grant starts only in the terminal', { timeout: 60_000 }, async () => {
  rig = await googleRig();
  const { setup, google } = rig;
  const calendar = async () => ((await setup.settings(SLUG)).adapters as Record<string, unknown>).calendar;
  const approvals = createTerminalApprovals({ home: setup.home, ops: operations, services: setup.services });
  const settings = { clientId: CLIENT_ID, calendar: 'primary' };
  for (const surface of ['api', 'mcp'] as const) {
    const choose = { slug: SLUG as Slug, capability: 'calendar', adapter: CALENDAR_GOOGLE_ID, settings };
    const chosen = await gateApprovalRequired({ op: settingsAdapterOperation, input: choose, surface, approvals });
    expect(chosen.gated).toBe(true);
    const ask = {
      slug: SLUG as Slug,
      capability: 'calendar',
      'adapters.calendar': CALENDAR_GOOGLE_ID,
      [googleFields.client]: CLIENT_ID,
      'calendar.google.calendar': 'primary',
      'meetings.invite_address': DESK,
    };
    const asked = await gateApprovalRequired({ op: settingsWizardOperation, input: ask, surface, approvals });
    expect(asked.gated).toBe(true);
  }
  expect(await calendar()).toBeNull();

  // Adding a receptionist waits for nobody, so from a client it takes no calendar.
  const added = await setup.services.createReceptionist(setup.home, {
    answers: {
      ...plainAnswers('front-desk'),
      'adapters.calendar': CALENDAR_GOOGLE_ID,
      [googleFields.client]: CLIENT_ID,
      'calendar.google.calendar': 'primary',
    },
    by: { actor: 'operator', via: 'api' },
  });
  expect(added.ok).toBe(false);

  // A script at the terminal has nobody to open a browser: the setup stops and changes nothing.
  const secretFile = join(setup.home, '..', 'client-secret');
  writeFileSync(secretFile, google.clientSecret, { mode: 0o600 });
  const answers = join(setup.home, '..', 'answers.yaml');
  writeFileSync(
    answers,
    [
      `adapters.calendar: ${CALENDAR_GOOGLE_ID}`,
      `${googleFields.client}: ${CLIENT_ID}`,
      `${googleFields.secret}_file: ${secretFile}`,
      `meetings.invite_address: ${DESK}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  const before = snapshot(setup.home);
  const scripted = await setup.run([...CALENDAR_WIZARD, '--answers', answers, '--yes']);
  expect(scripted.code).not.toBe(0);
  expect(snapshot(setup.home)).toEqual(before);

  // Nobody asked the provider for anything, and no address for a browser was shown.
  expect(google.server.requestCount).toBe(0);
  expect(scripted.out + scripted.err).not.toContain('accounts.google.com');
  expect(await calendar()).toBeNull();

  // The same person at the prompt gets the grant.
  expect((await rig.setUp(async (address, provider) => provider.sayYes(address))).code).toBe(0);
  expect(await calendar()).toEqual({ id: CALENDAR_GOOGLE_ID, settings });
});
