// PANT-3220 (S14-03): `cardea settings wizard <slug> calendar --answers <file>` never contradicts
// itself about `meetings.invite_address`. A file that leaves it out is not stopped for it; a file that
// names it is never told it is not a question. The address stays protected (D41): with --yes a change of
// it is refused and says what to do; confirmed by a person at the terminal, it is stored. At the prompt
// the wizard proposes the receptionist's own plus address (D69), and only there.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CALENDAR_GOOGLE_ID } from '../../src/adapters/calendar/google/index.js';
import { CLIENT_ID, googleFields } from '../support/fake-google-calendar.js';
import { CALENDAR_WIZARD, DESK, SLUG } from './calendar-support.js';
import { ADDRESS, type GoogleRig, googleRig } from './google-support.js';

let rig: GoogleRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const person = { confirm: async () => true };
const CONTRADICTION = /not a question of this wizard|Setup stopped at invite_address/;

/** An answers file for calendar.google with the permission already given, and `more` lines. */
function answersFile(r: GoogleRig, more: string[]): string {
  const dir = join(r.setup.home, '..');
  writeFileSync(join(dir, 'client-secret'), r.google.clientSecret, { mode: 0o600 });
  writeFileSync(join(dir, 'permission'), r.google.refreshToken, { mode: 0o600 });
  const file = join(dir, 'calendar-answers.yaml');
  writeFileSync(
    file,
    [
      `adapters.calendar: ${CALENDAR_GOOGLE_ID}`,
      `${googleFields.client}: ${CLIENT_ID}`,
      `${googleFields.secret}_FILE: ${join(dir, 'client-secret')}`,
      `${CALENDAR_GOOGLE_ID}.REFRESH_TOKEN_FILE: ${join(dir, 'permission')}`,
      `${CALENDAR_GOOGLE_ID}.calendar: primary`,
      ...more,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  return file;
}

const meetingsOf = async (r: GoogleRig) =>
  (await r.setup.settings(SLUG)).meetings as Record<string, unknown> | undefined;
const calendarOf = async (r: GoogleRig) =>
  ((await r.setup.settings(SLUG)).adapters as Record<string, unknown>).calendar;

describe('the calendar answers file and the invite address (PANT-3220)', () => {
  it('a file without the address is not stopped for it, and keeps what is stored', async () => {
    rig = await googleRig();
    const run = await rig.setup.run([...CALENDAR_WIZARD, '--answers', answersFile(rig, []), '--yes']);
    expect(run.err).not.toMatch(CONTRADICTION);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(await calendarOf(rig)).toMatchObject({ id: CALENDAR_GOOGLE_ID });
    expect(await meetingsOf(rig)).not.toHaveProperty('invite_address');
  });

  it('a file with the address: --yes is refused as D41 says, a person at the terminal stores it', async () => {
    rig = await googleRig();
    const file = answersFile(rig, [`meetings.invite_address: ${DESK}`]);

    const scripted = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file, '--yes']);
    expect(scripted.code).toBe(1);
    expect(scripted.err).not.toMatch(CONTRADICTION);
    expect(scripted.err).toContain('changing meetings.invite_address needs a person to confirm it');
    expect(scripted.err).toContain('without --yes');
    expect(await calendarOf(rig)).toBeNull();

    const confirmed = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file], undefined, person);
    expect(confirmed.err).toBe('');
    expect(confirmed.code).toBe(0);
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: DESK });

    // The same file again changes nothing protected, so --yes now goes through.
    const again = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file, '--yes']);
    expect(again.err).toBe('');
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: DESK });
  });

  it('a file that names the address beside every_event is never told it is not a question', async () => {
    rig = await googleRig();
    const file = answersFile(rig, ['meetings.select: every_event', `meetings.invite_address: ${DESK}`]);
    const run = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file], undefined, person);
    expect(run.err).not.toMatch(CONTRADICTION);
    expect(run.err).toBe('');
    expect(await meetingsOf(rig)).toMatchObject({ select: 'every_event', invite_address: DESK });
  });

  it('a file that says no to meetings and still names the address is refused, and nothing is stored (PANT-3161)', async () => {
    rig = await googleRig();
    const file = answersFile(rig, ['meetings.join: false', `meetings.invite_address: ${DESK}`]);
    const run = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file], undefined, person);
    expect(run.code).toBe(1);
    expect(run.err).toContain('meetings.invite_address is not a question of this wizard');
    expect(await calendarOf(rig)).toBeNull();
    expect(await meetingsOf(rig)).not.toHaveProperty('invite_address');
  });
});

describe('the proposed address (PANT-3220, D69)', () => {
  it('the prompt proposes the plus address of the account the calendar belongs to', async () => {
    rig = await googleRig();
    const { google } = rig;
    google.calendars.set('Concierge@Example.com', []);
    const browsed: Promise<unknown>[] = [];
    // No reply for the address: the person presses Enter on what the prompt proposes.
    const run = await rig.atTerminal(
      CALENDAR_WIZARD,
      {
        'adapters.calendar': CALENDAR_GOOGLE_ID,
        [googleFields.client]: CLIENT_ID,
        [googleFields.secret]: google.clientSecret,
        [`${CALENDAR_GOOGLE_ID}.calendar`]: 'Concierge@Example.com',
      },
      true,
      (lines) => {
        const address = lines.find((line) => ADDRESS.test(line));
        if (address !== undefined) browsed.push(google.sayYes(address));
      },
    );
    await Promise.all(browsed);
    expect(run.err).toBe('');
    expect(run.prompter.asked).toContain('meetings.invite_address');
    expect(await meetingsOf(rig)).toMatchObject({ invite_address: `concierge+${SLUG}@example.com` });
  });

  it('a script never takes the proposal', async () => {
    rig = await googleRig();
    rig.google.calendars.set('concierge@example.com', []);
    const file = answersFile(rig, []);
    writeFileSync(file, readFileSync(file, 'utf8').replace('calendar: primary', 'calendar: concierge@example.com'));
    const run = await rig.setup.run([...CALENDAR_WIZARD, '--answers', file, '--yes']);
    expect(run.err).toBe('');
    expect(await meetingsOf(rig)).not.toHaveProperty('invite_address');
  });
});
