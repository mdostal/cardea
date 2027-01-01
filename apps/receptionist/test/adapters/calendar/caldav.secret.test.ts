// J3.55: the user name and the password of a calendar account are in the secret store and nowhere else:
// not in a file, an output line, an error, a setting, an audit row or the doctor's findings.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CALENDAR_CHOICE_FIELD, type CalendarReader } from '../../../src/contracts/calendar.js';
import { caldavAccount } from '../../support/fake-calendar.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { CALENDAR_WIZARD, type CalendarRig, caldavReplies, calendarRig, SLUG } from '../../wizard/calendar-support.js';
import { files, secretsEnv } from '../../wizard/setup-support.js';
import { failure, signal, WINDOW } from './caldav-rig.js';

let rig: CalendarRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const USER = 'MARKER-user-5102';
const PASSWORD = 'MARKER-password-7731';

it('the password is a secret', async () => {
  rig = await calendarRig();
  const { setup, server } = rig;
  const account = { username: USER, password: PASSWORD, calendars: [{ id: 'work', name: 'Work' }] };
  const origin = new URL('/', server.url).href;
  const replies = caldavReplies({ ...account, server: origin, calendar: '1. Work' });
  const said: string[] = [];
  const type = async (): Promise<number> => {
    const run = await (rig as CalendarRig).atTerminal(CALENDAR_WIZARD, replies);
    said.push(run.out, run.err, ...run.prompter.shown, ...run.prompter.problems, ...run.questions);
    return run.code;
  };

  // Refused while it is being set up, then set up.
  server.setBehavior({ status: 401, body: `${USER} ${PASSWORD}` });
  expect(await type()).toBe(1);
  server.setBehavior(caldavAccount(account));
  expect(await type()).toBe(0);

  // Read, refused, and looked at by the doctor.
  const runtime = setup.mechanism.open(setup.home);
  try {
    const opened = await runtime.resolver.get(SLUG, 'calendar');
    if (!opened.ok) throw new Error(opened.reason);
    const calendar = opened.instance as CalendarReader;
    await calendar.list(WINDOW, signal());
    server.setBehavior({ status: 500, body: `${USER} ${PASSWORD}` });
    said.push((await failure(calendar.list(WINDOW, signal()))).said);
  } finally {
    await runtime.close();
  }
  said.push(JSON.stringify(await setup.mechanism.doctor(setup.home)), (await setup.run(['doctor'])).out);
  said.push(JSON.stringify(await setup.audit(SLUG)), JSON.stringify(await setup.settings(SLUG)));

  const env = secretsEnv(setup.home);
  expect(env).toContain(USER);
  expect(env).toContain(PASSWORD);
  const holding = files(setup.home).filter((rel) => readFileSync(join(setup.home, rel)).includes('MARKER-'));
  expect(holding).toEqual([SECRETS_FILE]);
  expect(said.join('\n')).not.toContain('MARKER-');

  // Written out in an answers file, as a command line would have it, the password is not taken.
  const inline = join(setup.home, '..', 'answers.yaml');
  const lines = Object.entries(replies).filter(([key]) => key !== CALENDAR_CHOICE_FIELD);
  writeFileSync(inline, lines.map(([key, value]) => `${key}: ${value}\n`).join(''), { mode: 0o600 });
  const refused = await setup.run([...CALENDAR_WIZARD, '--answers', inline, '--yes']);
  expect(refused.code).toBe(1);
  expect(refused.err).toMatch(/protected value/);
  expect(refused.err).not.toContain('MARKER-');
});
