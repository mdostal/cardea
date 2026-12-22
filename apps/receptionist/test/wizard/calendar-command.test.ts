// J3.24, J3.25, J3.131: `cardea settings wizard <slug> calendar` is how a calendar is set up. The real
// program runs with a fake prompt and a fake calendar server: the calendar is read once before anything
// is stored, an address on a private network needs a person, and a calendar that cannot be read changes
// nothing.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { operations } from '../../src/operations/index.js';
import { settingsWizardOperation } from '../../src/operations/ops/settings.js';
import type { Slug } from '../../src/store/slug.js';
import {
  CALENDAR_WIZARD,
  type CalendarRig,
  calendarRig,
  DESK,
  FEED_FIELD,
  feedReplies,
  SLUG,
} from './calendar-support.js';
import { files, NUMBERS_ALPHA, plainAnswers, secretsEnv, snapshot } from './setup-support.js';
import { testAdapter } from './support.js';

let rig: CalendarRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const calendarOf = async ({ setup }: CalendarRig) =>
  ((await setup.settings(SLUG)).adapters as Record<string, unknown>).calendar;
const meetingsOf = async ({ setup }: CalendarRig) => (await setup.settings(SLUG)).meetings;

/** The files of the home that hold `text`. */
const holding = (home: string, text: string): string[] =>
  files(home).filter((rel) => readFileSync(join(home, rel)).includes(text));

describe('the calendar setup command (J3.24, J3.25, J3.131)', { timeout: 120_000 }, () => {
  it('copies only this receptionist’s Google key and lets settings switch back to captions', async () => {
    rig = await calendarRig();
    const { setup, server } = rig;
    const key = 'test-google-listening';
    writeFileSync(join(setup.home, 'secrets.env'), `CARDEA_SECRET__STUDIO__LLM_PGOOGLE__API_KEY=${key}\n`, {
      mode: 0o600,
      flag: 'a',
    });
    const run = await rig.atTerminal(CALENDAR_WIZARD, { ...feedReplies(server.url), 'meetings.stt': 'stt.google' });
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(await meetingsOf(rig)).toMatchObject({ stt: 'stt.google' });
    expect(secretsEnv(setup.home)).toContain(`CARDEA_SECRET__STUDIO__STT_PGOOGLE__API_KEY=${key}`);
    expect(holding(setup.home, key)).toEqual(['secrets.env']);
    expect(run.out + run.prompter.shown.join(' ')).not.toContain(key);
    const changed = await rig.atTerminal(['settings', 'set', SLUG, 'meetings.stt', 'captions'], {});
    expect(changed.code).toBe(0);
    expect(await meetingsOf(rig)).toMatchObject({ stt: 'captions' });
  });

  it('the command sets up a calendar that finds invitations', async () => {
    rig = await calendarRig();
    const { setup, server } = rig;

    const run = await rig.atTerminal(CALENDAR_WIZARD, {
      ...feedReplies(server.url),
      'meetings.invite_address': 'Desk@Example.com',
    });
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(run.prompter.asked).toEqual([
      'adapters.calendar',
      FEED_FIELD,
      'meetings.join',
      'meetings.select',
      'meetings.invite_address',
      'meetings.stt',
      'meetings.opening_line',
    ]);

    // Read once, as a test, while the address was held in memory only.
    expect(server.requestCount).toBe(1);
    expect(rig.secretsAtRead).toEqual([expect.not.stringContaining(String(server.port))]);

    expect(await calendarOf(rig)).toEqual({ id: CALENDAR_ICS_FEED_ID, settings: { allowPrivate: true } });
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: DESK });
    // The feed address is in the secret store and nowhere else, the output included.
    expect(holding(setup.home, server.url)).toEqual(['secrets.env']);
    expect(run.out + run.prompter.shown.join('\n') + run.questions.join('\n')).not.toContain(server.url);

    // Each change has its row; the address people invite is named by its key only.
    const rows = (await setup.audit(SLUG)).slice(-2);
    expect(rows).toMatchObject([
      {
        kind: 'adapter_changed',
        setting_key: 'adapters.calendar',
        to_value: CALENDAR_ICS_FEED_ID,
        confirmed_via: 'prompt',
      },
      { kind: 'settings_changed', setting_key: 'meetings.invite_address', from_value: null, to_value: null },
    ]);
    const findings = await setup.mechanism.doctor(setup.home);
    expect(findings.filter((f) => f.adapter === CALENDAR_ICS_FEED_ID && f.level === 'fail')).toEqual([]);

    // Run again, Enter keeps what is stored; another answer is stored, and the address stays.
    const again = await rig.atTerminal(CALENDAR_WIZARD, { [FEED_FIELD]: server.url });
    expect(again.err).toBe('');
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: DESK });
    const every = await rig.atTerminal(CALENDAR_WIZARD, { [FEED_FIELD]: server.url, 'meetings.select': 'every_event' });
    expect(every.err).toBe('');
    expect(every.prompter.asked).not.toContain('meetings.invite_address');
    expect(await meetingsOf(rig)).toMatchObject({ select: 'every_event', invite_address: DESK });
    expect((await setup.audit(SLUG)).at(-1)).toMatchObject({
      setting_key: 'meetings.select',
      from_value: 'attendee',
      to_value: 'every_event',
    });
  });

  it('a private address needs a person', async () => {
    rig = await calendarRig();
    const { setup, server } = rig;
    const before = snapshot(setup.home);
    const untouched = async () => {
      expect(snapshot(setup.home)).toEqual(before);
      expect(await calendarOf(rig as CalendarRig)).toBeNull();
      expect(server.requestCount).toBe(0);
    };

    // The review is agreed to; the address itself is not.
    const declined = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(server.url), [true, false]);
    expect(declined.code).toBe(1);
    expect(declined.questions.at(-1)).toMatch(/on this machine or a private network/);
    expect(declined.err).toMatch(/private or loopback host.*Nothing was changed/);
    await untouched();

    // A script's yes confirms the change, not the address: neither silently nor by saying so in the file.
    const feed = join(setup.home, '..', 'feed-address');
    writeFileSync(feed, server.url, { mode: 0o600 });
    const script = (more: string[]) => {
      const file = join(setup.home, '..', 'answers.yaml');
      writeFileSync(
        file,
        [
          `adapters.calendar: ${CALENDAR_ICS_FEED_ID}`,
          `${FEED_FIELD}_FILE: ${feed}`,
          'meetings.select: attendee',
          `meetings.invite_address: ${DESK}`,
          ...more,
          '',
        ].join('\n'),
        { mode: 0o600 },
      );
      return setup.run([...CALENDAR_WIZARD, '--answers', file, '--yes']);
    };
    for (const more of [[], [`${CALENDAR_ICS_FEED_ID}.allowPrivate: true`]]) {
      const run = await script(more);
      expect(run.code).toBe(1);
      expect(run.err).toMatch(/needs a person to confirm it|private or loopback host/);
      expect(run.err).not.toContain(server.url);
      await untouched();
    }

    const confirmed = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(server.url));
    expect(confirmed.err).toBe('');
    expect(await calendarOf(rig)).toMatchObject({ settings: { allowPrivate: true } });
  });

  it('a feed that cannot be read changes nothing', async () => {
    rig = await calendarRig();
    const { setup, server } = rig;
    const before = snapshot(setup.home);
    const marker = 'SECRET-FEED-TOKEN-119';
    const address = `https://127.0.0.1:${server.port}/feed/${marker}`;

    for (const [behavior, reason] of [
      [{ status: 404, body: `nothing at ${marker}` }, /HTTP|error/i],
      [{ body: `<html>${marker}</html>`, contentType: 'text/html' }, /calendar/i],
    ] as const) {
      server.setBehavior(behavior);
      const run = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(address));
      expect(run.code).toBe(1);
      expect(run.err).toContain('read once as a test and failed');
      expect(run.err).toMatch(reason);
      expect(run.err).toContain('Nothing was changed');
      expect(run.err + run.out + run.prompter.shown.join('\n')).not.toContain(marker);
      expect(snapshot(setup.home)).toEqual(before);
    }
    // An address that is no https address at all is refused before it is asked for anything.
    server.resetCount();
    const plain = await rig.atTerminal(CALENDAR_WIZARD, feedReplies(server.httpUrl));
    expect(plain.code).toBe(1);
    expect(plain.err).not.toContain(server.httpUrl);
    expect(server.requestCount).toBe(0);
    expect(await calendarOf(rig)).toBeNull();
    expect(snapshot(setup.home)).toEqual(before);
  });

  it('only a pending approval from a client', async () => {
    rig = await calendarRig();
    const { setup, server } = rig;
    const approvals = createTerminalApprovals({ home: setup.home, ops: operations, services: setup.services });
    const input = {
      slug: SLUG as Slug,
      capability: 'calendar',
      'adapters.calendar': CALENDAR_ICS_FEED_ID,
      [`${CALENDAR_ICS_FEED_ID}.allowPrivate`]: true,
      'meetings.select': 'every_event',
    };
    for (const surface of ['api', 'mcp'] as const) {
      const result = await gateApprovalRequired({ op: settingsWizardOperation, input, surface, approvals });
      expect(result.gated).toBe(true);
    }
    expect(await calendarOf(rig)).toBeNull();
    expect(server.requestCount).toBe(0);
    expect(secretsEnv(setup.home)).not.toContain('FEED_URL');

    // The person who decides reads what it would let in.
    const said = settingsWizardOperation.confirm?.describe(input);
    expect(said).toContain('Every event on the calendar counts as an invitation.');
    expect(said).toContain('on this machine or a private network');
    expect(
      settingsWizardOperation.confirm?.describe({
        ...input,
        'meetings.select': 'attendee',
        'meetings.invite_address': DESK,
      }),
    ).toContain(`events that invite "${DESK}"`);

    // Adding a receptionist is not gated, so it cannot carry a calendar from a client either.
    const added = await setup.services.createReceptionist(setup.home, {
      answers: {
        ...plainAnswers('front-desk'),
        'adapters.calendar': 'calendar.other',
        'meetings.select': 'every_event',
      },
      by: { actor: 'operator', via: 'api' },
    });
    expect(added.ok).toBe(false);
    expect(await setup.rows()).toHaveLength(1);
  });

  it('the invitation question is asked for every calendar adapter', async () => {
    const other = testAdapter('calendar.other', [
      { id: 'info', title: 'Other calendar', help: 'Nothing to set.', fields: [] },
    ]);
    rig = await calendarRig([
      { ...other, create: async () => ({ list: async () => ({ events: [], complete: true, skipped: 0 }) }) },
    ]);
    const run = await rig.atTerminal(CALENDAR_WIZARD, {
      'adapters.calendar': 'calendar.other',
      'meetings.invite_address': DESK,
    });
    expect(run.err).toBe('');
    expect(run.prompter.asked).toEqual([
      'adapters.calendar',
      'meetings.join',
      'meetings.select',
      'meetings.invite_address',
      'meetings.stt',
      'meetings.opening_line',
    ]);
    expect(await calendarOf(rig)).toEqual({ id: 'calendar.other', settings: {} });
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: DESK });

    // Not asked when no calendar is chosen, and not of another capability.
    const none = await rig.atTerminal(CALENDAR_WIZARD, { 'adapters.calendar': 'none' });
    expect(none.prompter.asked).toEqual(['adapters.calendar']);
    const numbers = await rig.atTerminal(['settings', 'wizard', SLUG, 'numbers'], {
      'adapters.numbers': NUMBERS_ALPHA.id,
      'numbers.alpha.ACCOUNT_KEY': 'example-account',
      'numbers.alpha.plan': 'local',
    });
    expect(numbers.prompter.asked).not.toContain('meetings.select');
  });

  it('setup asks it too, and a first receptionist is created with the answer', async () => {
    rig = await calendarRig();
    const { server } = rig;
    const add = ['receptionist', 'add', 'front-desk', '--brand', 'Front', '--blurb', 'Desk.', '--no-record-audio'];
    server.setBehavior({ status: 500 });
    const failed = await rig.atTerminal(add, feedReplies(server.url));
    expect(failed.err).toMatch(/read once as a test and failed.*Nothing was created/);
    expect(await rig.setup.rows()).toHaveLength(1);

    server.setBehavior({});
    const made = await rig.atTerminal(add, feedReplies(server.url));
    expect(made.err).toBe('');
    expect(await rig.setup.settings('front-desk')).toMatchObject({
      adapters: { calendar: { id: CALENDAR_ICS_FEED_ID } },
      meetings: { invite_address: DESK },
    });
    const row = (await rig.setup.audit('front-desk')).find((r) => r.setting_key === 'meetings.invite_address');
    expect(row).toMatchObject({ from_value: null, to_value: null, confirmed_via: 'prompt' });
  });
});
