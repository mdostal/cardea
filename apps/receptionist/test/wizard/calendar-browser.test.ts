// PANT-3072 (D41): a calendar chosen in the browser setup does not refuse the new receptionist. The
// receptionist is made without it, and the calendar, link included, waits as one pending approval:
// nothing of it is used, and the link is in no secret, input, summary or output, until a person
// approves it at the terminal. Refused, it leaves no trace.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID, calendarIcsFeedDescriptor } from '../../src/adapters/calendar/ics-feed/index.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { heldCalendarLink } from '../../src/control/ui/browser-operations.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { receptionistAddOperation } from '../../src/operations/ops/receptionist.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';
import { CALENDAR_ON_THE_PAGE } from '../../src/wizard/setup.js';
import { type FakeCalendarServer, startFakeCalendarServer } from '../support/fake-calendar.js';
import { DESK, FEED_FIELD } from './calendar-support.js';
import { plainAnswers, request, type SetupHome, secretsEnv, setupHome } from './setup-support.js';

// A public-looking link the test serves from the fake calendar; nothing reaches the network.
const LINK = 'https://calendar.example.test/private/feed.ics';
const SLUG = 'front';

let server: FakeCalendarServer;
let h: SetupHome;

beforeEach(async () => {
  server = await startFakeCalendarServer();
  h = setupHome([
    calendarIcsFeedDescriptor({
      fetchImpl: (input, init) =>
        server.fetchImpl(String(input).replace('https://calendar.example.test', server.url), init),
    }),
  ]);
  const made = await h.services.initInstance(h.home, request(plainAnswers('studio')));
  if (!made.ok) throw new Error(made.reason);
});

afterEach(async () => {
  await server.close();
});

/** The browser's `receptionist.add`: the calendar answers in the body, the link held apart. */
async function addFromBrowser(link = LINK) {
  const body = {
    ...plainAnswers(SLUG),
    'adapters.calendar': CALENDAR_ICS_FEED_ID,
    'meetings.invite_address': DESK,
    [FEED_FIELD]: link,
    'character.mode': 'none',
  };
  const split = heldCalendarLink(receptionistAddOperation, body, h.mechanism.registry);
  if (split === undefined) throw new Error('the link was not held');
  expect(split.input).not.toHaveProperty(FEED_FIELD);
  const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services, secrets: split.held });
  return (await operations.invoke(ctx, 'receptionist.add', split.input)) as Record<string, unknown>;
}

async function registryRows(sql: string): Promise<Record<string, unknown>[]> {
  const store = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await store.all<Record<string, unknown>>(sql);
  } finally {
    await store.close();
  }
}

const calendarOf = async () => ((await h.settings(SLUG)).adapters as Record<string, { id: string } | null>).calendar;

it('a calendar chosen in the browser becomes one pending approval, and nothing of it is used before it is approved', async () => {
  const output = await addFromBrowser();
  expect(output.slug).toBe(SLUG);
  expect(typeof output.calendar_approval).toBe('string');
  expect(JSON.stringify(output)).not.toContain(LINK);

  expect((await h.rows()).map((row) => row.slug)).toContain(SLUG);
  expect(await calendarOf()).toBeNull();
  expect(secretsEnv(h.home)).not.toContain(LINK);

  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services });
  const pending = await approvals.list();
  expect(pending.map((approval) => [approval.id, approval.operation])).toEqual([
    [output.calendar_approval, 'settings.wizard'],
  ]);
  expect(JSON.stringify(pending)).not.toContain(LINK);
  expect(JSON.stringify(await registryRows('select * from approvals'))).not.toContain(LINK);
  expect(JSON.stringify(await h.audit(SLUG))).not.toContain(LINK);
  expect(JSON.stringify(await h.systemAudit())).not.toContain(LINK);

  const approved = await approvals.approve(String(output.calendar_approval), 'alice');
  expect(approved.ok).toBe(true);
  expect((await calendarOf())?.id).toBe(CALENDAR_ICS_FEED_ID);
  expect(secretsEnv(h.home)).toContain(LINK);
  expect(await registryRows('select * from approval_secrets')).toEqual([]);
});

it('a refused calendar leaves no trace of its link', async () => {
  const output = await addFromBrowser();
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services });
  const refused = await approvals.refuse(String(output.calendar_approval), 'alice');
  expect(refused.ok).toBe(true);

  expect(await calendarOf()).toBeNull();
  expect(secretsEnv(h.home)).not.toContain(LINK);
  expect(await registryRows('select * from approval_secrets')).toEqual([]);
  expect(JSON.stringify(await registryRows('select * from approvals'))).not.toContain(LINK);
  expect(await approvals.list()).toEqual([]);
  expect(readFileSync(join(h.home, INSTANCE_DB)).includes(LINK)).toBe(false);
});

it('a calendar whose link was left empty does not stop the receptionist: the page says where to connect it', async () => {
  const output = await addFromBrowser('');
  expect(output.slug).toBe(SLUG);
  expect((await h.rows()).map((row) => row.slug)).toContain(SLUG);
  expect(await calendarOf()).toBeNull();
  // No approval: approving asks for nothing, so it could not set the calendar up.
  expect(output.calendar_approval).toBeUndefined();
  // Read on the page: it names the Calendar page, never a command (PANT-3649).
  expect(output.calendar_notes).toEqual([expect.stringContaining(CALENDAR_ON_THE_PAGE)]);
  expect(JSON.stringify(output.calendar_notes)).not.toContain('cardea ');
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services });
  expect(await approvals.list()).toEqual([]);
  expect(await registryRows('select * from approval_secrets')).toEqual([]);
});

it('only a calendar link is held: any other protected value, or a file reference, is not', () => {
  const { registry } = h.mechanism;
  expect(
    heldCalendarLink(receptionistAddOperation, { ...plainAnswers(SLUG), [`${FEED_FIELD}_FILE`]: '/x' }, registry),
  ).toBe(undefined);
  expect(
    heldCalendarLink(receptionistAddOperation, { ...plainAnswers(SLUG), 'numbers.alpha.ACCOUNT_KEY': 'k' }, registry),
  ).toBe(undefined);
  expect(heldCalendarLink(receptionistAddOperation, { ...plainAnswers(SLUG), [FEED_FIELD]: 7 }, registry)).toBe(
    undefined,
  );
  expect(heldCalendarLink(receptionistAddOperation, plainAnswers(SLUG), registry)?.held.size).toBe(0);
});

it('wizard.next marks the link of a new receptionist as held until approved, and only that one', async () => {
  const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services });
  const answers = { ...plainAnswers(SLUG), 'adapters.calendar': CALENDAR_ICS_FEED_ID };
  const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as {
    protected_values: { field: string; held_for_approval?: true }[];
  };
  expect(reply.protected_values.find((value) => value.field === FEED_FIELD)?.held_for_approval).toBe(true);

  const existing = (await operations.invoke(ctx, 'wizard.next', {
    slug: 'studio',
    capability: 'calendar',
    answers: { 'adapters.calendar': CALENDAR_ICS_FEED_ID },
  })) as { protected_values: { field: string; held_for_approval?: true }[] };
  expect(existing.protected_values.map((value) => value.field)).toContain(FEED_FIELD);
  expect(existing.protected_values.find((value) => value.field === FEED_FIELD)?.held_for_approval).toBeUndefined();
});
