// S16-10 (PANT-3290): from the drafts of a setup interview to working receptionists. One card each, assumed
// answers marked, one confirmation at the terminal for the whole batch (D41), then only the connections the
// drafts need, in order (D105). The interview is seeded as the talk would have stored it; fixtures are placeholders.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recordCall, UNKNOWN_CALL_FACTS } from '../../src/calls/sqlite-store.js';
import { cliServices } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { setupBooking } from '../../src/core/booking.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import { joinFollowUp } from '../../src/core/setup-follow-up.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { CONNECTIONS, planIntake } from '../../src/intake/apply.js';
import { type Answer, type Checklist, emptyChecklist } from '../../src/intake/checklist.js';
import { followUpOf } from '../../src/intake/follow-up.js';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';
import { operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { fakeGoogle } from '../support/fake-google-booking.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const NAME = 'first-interview';
const known = (value: string, more: Partial<Answer> = {}): Answer => ({ state: 'known', value, quote: value, ...more });

/** A shop that wants one receptionist for customers and one for its own team. */
function twoReceptionists(booking?: 'off' | 'hold' | 'book'): Checklist {
  const list = emptyChecklist();
  list.company.company_name = known('Example Shop');
  list.company.business = known('a small repair shop');
  list.company.how_many = known('two');
  list.company.tone = { state: 'assumed', value: 'polished', choice: 'polished' };
  if (booking !== undefined) list.company.booking = known(booking, { choice: booking });
  list.receptionists = [
    {
      id: 'r1',
      label: 'Front desk',
      items: {
        purpose: known('tell customers how their repair is going'),
        levels: known('customers', { choice: 'outside' }),
      },
    },
    {
      id: 'r2',
      label: 'Team line',
      items: {
        purpose: known('help the team on the road'),
        levels: known('our own team', { choice: 'inside' }),
      },
    },
  ];
  return list;
}

async function ready(list: Checklist): Promise<FakeInstall> {
  install = fakeInstall();
  expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
  const intakes = await install.services.intakes?.(install.home, SLUG as Slug);
  if (intakes === undefined) throw new Error('setup interviews are not available');
  await intakes.begin(NAME, 'ct-example');
  await intakes.save(NAME, list, true);
  return install;
}

const slugs = async (h: FakeInstall) => (await h.services.listReceptionists(h.home)).map((row) => row.slug).sort();

async function setting(h: FakeInstall, slug: string, key: string) {
  const shown = await h.services.showSettings(h.home, slug as Slug);
  if (!shown.ok) throw new Error(shown.reason);
  return shown.settings.find(({ setting }) => setting === key)?.value;
}

describe('S16-10 intake apply', () => {
  it('S16.100: drafts for two receptionists, confirmed once in the terminal, make both with their own policy and levels', async () => {
    const h = await ready(twoReceptionists('hold'));
    const review = await h.run(['intake', 'review', SLUG, NAME, '--json']);
    expect(review.err).toBe('');
    const cards = JSON.parse(review.out);
    expect(cards.receptionists).toHaveLength(2);
    // An answer nobody gave is marked, and their words come back marked as untrusted.
    expect(cards.receptionists[0].answers).toContainEqual(expect.objectContaining({ item: 'tone', state: 'assumed' }));
    expect(JSON.stringify(cards.receptionists[0].brand)).toMatch(/untrusted|Example Shop/);
    expect(await slugs(h)).toEqual([SLUG]);

    const asked: string[] = [];
    const confirm = async (message: string) => {
      asked.push(message);
      return true;
    };
    const applied = await h.run(['intake', 'apply', SLUG, NAME, '--json'], { confirm, isTerminal: true });
    expect(applied.err).toBe('');
    // One question for the whole batch, and it shows the cards: assumed answers and the protected changes.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Create 2 receptionists:');
    expect(asked[0]).toContain('(assumed) tone');
    expect(asked[0]).toContain('knowledge.levels -> public,receptionist');
    expect(asked[0]).toContain('answering stays off');
    const result = JSON.parse(applied.out);
    const [front, team] = result.created.map(({ slug }: { slug: string }) => slug);
    expect(await slugs(h)).toEqual([SLUG, front, team].sort());

    expect(await setting(h, front, 'persona.audience')).toBe('outside');
    expect(await setting(h, front, 'knowledge.levels')).toBe('public');
    expect(await setting(h, team, 'persona.audience')).toBe('inside');
    expect(await setting(h, team, 'knowledge.levels')).toBe('public,receptionist');
    for (const slug of [front, team]) {
      expect(await setting(h, slug, 'booking.mode')).toBe('hold');
      // A draft never lets a receptionist answer on its own.
      expect(await setting(h, slug, 'response_rules.may_respond')).toBe(false);
    }
    expect(result.connections.map(({ connection }: { connection: string }) => connection)).toEqual([
      'calendar',
      'reach',
      'contacts',
    ]);
    expect(result.next).toBe(`cardea settings wizard ${front} calendar`);
  });

  it('S16.100: a script cannot confirm the batch, and an edit leaves a card out', async () => {
    const h = await ready(twoReceptionists());
    for (const extra of [[], ['--yes']]) {
      const scripted = await h.run(['intake', 'apply', SLUG, NAME, ...extra]);
      expect(scripted.exitCode).toBe(1);
    }
    expect(await slugs(h)).toEqual([SLUG]);
    const edits = join(h.home, 'edits.json');
    writeFileSync(
      edits,
      JSON.stringify([
        { id: 'r2', skip: true },
        { id: 'r1', slug: 'counter', sound: 'brief', opening: 'Hi, {name} here at {answers_for}.' },
      ]),
    );
    const applied = await h.run(['intake', 'apply', SLUG, NAME, '--edits', edits, '--json'], {
      confirm: true,
      isTerminal: true,
    });
    expect(applied.err).toBe('');
    expect(JSON.parse(applied.out)).toMatchObject({ created: [{ id: 'r1', slug: 'counter' }], skipped: ['r2'] });
    expect(await slugs(h)).toEqual(['counter', SLUG].sort());
    // The first words the person chose on the card (D136).
    expect(await setting(h, 'counter', 'calls.opening_line')).toBe('Hi, {name} here at {answers_for}.');
  });

  it('S16.101: a draft that would switch on answering, accepted over the API, waits for the terminal', async () => {
    const h = await ready(twoReceptionists());
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.services as never, approvals }),
    });
    await app.ready();
    try {
      const viaApi = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/intake.apply',
        headers: bearer(TOKEN),
        payload: { slug: SLUG, name: NAME, edits: [{ id: 'r1', answering: true }] },
      });
      expect(viaApi.statusCode).toBe(202);
      expect(viaApi.json()).toMatchObject({ data: { pending_approval: { id: expect.any(String) } } });
    } finally {
      await app.close();
    }
    expect(await slugs(h)).toEqual([SLUG]);
  });

  it('S16.102: when no receptionist books meetings, the wizard never asks for a calendar', async () => {
    for (const booking of [undefined, 'off'] as const) {
      const plan = planIntake(twoReceptionists(booking), [SLUG]);
      expect(plan.connections.map(({ connection }) => connection)).not.toContain('calendar');
    }
    const h = await ready(twoReceptionists('off'));
    const review = JSON.parse((await h.run(['intake', 'review', SLUG, NAME, '--json'])).out);
    expect(review.connections.map(({ connection }: { connection: string }) => connection)).toEqual([
      'reach',
      'contacts',
    ]);
    const applied = await h.run(['intake', 'apply', SLUG, NAME, '--json'], { confirm: true, isTerminal: true });
    expect(applied.err).toBe('');
    const result = JSON.parse(applied.out);
    expect(result.connections.map(({ connection }: { connection: string }) => connection)).not.toContain('calendar');
    expect(result.next).not.toMatch(/calendar/);
  });

  it('asks for connections in the fixed order and keeps one the install already has (D105)', () => {
    const list = twoReceptionists('hold');
    list.company.hand_over = known('complaints go to a person');
    const all = planIntake(list, [SLUG]);
    expect(all.connections.map(({ connection }) => connection)).toEqual([...CONNECTIONS]);
    const kept = planIntake(list, [SLUG], [], new Set(['calendar']));
    expect(kept.connections[0]).toMatchObject({ connection: 'calendar', connected: true });
    // Only the people on the team need the contacts: an outside receptionist on its own does not.
    const outsideOnly = planIntake(list, [SLUG], [{ id: 'r2', skip: true }]);
    expect(outsideOnly.connections.map(({ connection }) => connection)).not.toContain('contacts');
    expect(outsideOnly.skipped).toEqual(['r2']);
    expect(() => planIntake(list, [SLUG], [{ id: 'r9' }])).toThrow(/no receptionist r9/);
    expect(() => planIntake(list, [SLUG], [{ id: 'r1', slug: SLUG }])).toThrow(/taken/);
  });
});

it('F.1–2 books a Google slot and joins once under the original host and interview name', async () => {
  const h = await ready(twoReceptionists('hold'));
  const applied = await h.run(['intake', 'apply', SLUG, NAME, '--json'], {
    confirm: async () => true,
    isTerminal: true,
  });
  expect(applied.err).toBe('');
  const slug = JSON.parse(applied.out).created[0].slug as Slug;
  const plan = followUpOf(h.home, slug);
  if (!plan) throw new Error('missing follow-up');
  const { adapter, event } = fakeGoogle();
  const book = setupBooking({
    now: () => Date.parse('2032-01-05T08:00:00Z'),
    open: () =>
      ({
        resolver: {
          get: async (_: string, kind: string) =>
            kind === 'booking' ? { ok: true, adapterId: 'booking.google', instance: adapter } : { ok: false },
        },
        close: async () => {},
      }) as unknown as HomeRuntime,
  });
  const services = cliServices();
  if (!services.booking) throw new Error('No booking service');
  const server = uiServer(h.home, { services: { ...services, booking: { ...services.booking, setupFollowUp: book } } });
  const { token } = await signIn(server, h.home);
  const post = (bearer: string, choice?: { start: string; email: string }) =>
    server.inject({
      method: 'POST',
      url: '/api/v1/ui/setup-follow-up',
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
      payload: { slug, choice },
    });
  expect((await post(operatorTokenOf(h.home))).statusCode).toBe(403);
  const offer = (await post(token)).json<{ times: string[] }>();
  expect(offer?.times).toHaveLength(3);
  expect(event).toEqual({});
  const start = offer?.times[1];
  if (!start) throw new Error('missing slot');
  const choice = { start, email: 'owner@example.com' };
  const result = (await post(token, choice)).json<{ booked: boolean; link: string }>();
  expect(result.booked).toBe(true);
  expect((await post(token, choice)).json()).toEqual({ available: false });
  expect(result?.link).toBe('https://meet.google.com/abc-defg-hij');
  expect(event).toMatchObject({
    start: { dateTime: start },
    conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  });

  await withReceptionistFile(h.home, slug, (db) =>
    recordCall(db, {
      callId: 'call-1',
      contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
      outcome: { kind: 'forwarded', targetId: 'private-target', mode: 'simulated', reached: 'yes' },
      endedAt: '2032-01-05T08:10:00.000Z',
      facts: UNKNOWN_CALL_FACTS,
    }),
  );
  const joins: string[] = [];
  const join = async (host: Slug, wanted: { intake?: string; text: string }, feedback: string) => {
    joins.push(host);
    expect(wanted.intake).toBe(NAME);
    expect(wanted.text).toBe(result.link);
    expect(feedback).toContain('forwarded 1');
    expect(feedback).not.toContain('private-target');
    const resumed = await (await h.services.intakes?.(h.home, host))?.begin(NAME, 'ct-example');
    expect(resumed?.resumed).toBe(true);
    expect(resumed?.checklist.company.company_name?.value).toBe('Example Shop');
  };
  await joinFollowUp(h.home, slug, Date.parse(start) - 1, join);
  expect(joins).toEqual([]);
  await joinFollowUp(h.home, slug, Date.parse(start), join);
  await joinFollowUp(h.home, slug, Date.parse(start) + 1, join);
  expect(joins).toEqual([SLUG]);
});
