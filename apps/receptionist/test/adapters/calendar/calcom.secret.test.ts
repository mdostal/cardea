// D4.4: the Cal.com API key with a marker appears only in the secret store across setup, reads, failures and doctor.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  CALCOM_API_KEY_SECRET,
  CALENDAR_CALCOM_ID,
  calendarCalcomDescriptor,
} from '../../../src/adapters/calendar/calcom/index.js';
import type { CalendarReader } from '../../../src/contracts/calendar.js';
import { type FakeCalcom, fakeCalcom } from '../../support/fake-calcom-calendar.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { CALENDAR_WIZARD, calendarRig, DESK, SLUG } from '../../wizard/calendar-support.js';
import { files, secretsEnv } from '../../wizard/setup-support.js';
import { failure, signal, WINDOW } from './caldav-rig.js';

let closeAll: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeAll?.();
  closeAll = undefined;
});

const KEY_MARKER = 'MARKER-calcom-key-8421';

it('keeps the API key marker only in the secret store across setup, reads, failures and doctor', async () => {
  const calcom: FakeCalcom = await fakeCalcom([], { apiKey: KEY_MARKER });
  const rig = await calendarRig([calendarCalcomDescriptor({ fetchImpl: calcom.fetchImpl })]);
  closeAll = async () => {
    await rig.close();
    await calcom.close();
  };

  const { setup } = rig;
  const said: string[] = [];

  const runWizard = async () => {
    const run = await rig.atTerminal(
      CALENDAR_WIZARD,
      {
        'adapters.calendar': CALENDAR_CALCOM_ID,
        [`${CALENDAR_CALCOM_ID}.${CALCOM_API_KEY_SECRET}`]: KEY_MARKER,
        'meetings.invite_address': DESK,
      },
      true,
    );
    said.push(run.out, run.err, ...run.prompter.shown, ...run.prompter.problems, ...run.questions);
    return run.code;
  };

  // Failure during setup read where server echoes the key in the error body.
  const echo = { status: 500, body: `error leaking ${KEY_MARKER}` };
  calcom.pageAnswers = [echo, echo];
  expect(await runWizard()).toBe(1);
  expect(secretsEnv(setup.home)).not.toContain(KEY_MARKER);

  // Successful setup.
  expect(await runWizard()).toBe(0);

  // Runtime reads and failures (401, 429, 500) that echo the key in error bodies.
  const runtime = setup.mechanism.open(setup.home);
  try {
    const opened = await runtime.resolver.get(SLUG, 'calendar');
    if (!opened.ok) throw new Error(opened.reason);
    const calendar = opened.instance as CalendarReader;
    await calendar.list(WINDOW, signal());

    for (const status of [401, 429, 500]) {
      calcom.pageAnswers = [
        { status, body: `provider said ${KEY_MARKER}` },
        { status, body: `provider said ${KEY_MARKER}` },
      ];
      said.push((await failure(calendar.list(WINDOW, signal()))).said);
      calcom.pageAnswers = [];
    }
  } finally {
    await runtime.close();
  }

  // Doctor, audit, and settings.
  said.push(JSON.stringify(await setup.mechanism.doctor(setup.home)), (await setup.run(['doctor'])).out);
  said.push(JSON.stringify(await setup.audit(SLUG)), JSON.stringify(await setup.settings(SLUG)));

  const env = secretsEnv(setup.home);
  expect(env).toContain(KEY_MARKER);
  const holding = files(setup.home).filter((rel) => readFileSync(join(setup.home, rel)).includes(KEY_MARKER));
  expect(holding).toEqual([SECRETS_FILE]);
  expect(said.join('\n')).not.toContain(KEY_MARKER);
});
