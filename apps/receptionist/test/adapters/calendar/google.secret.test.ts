// J3.64: the client secret and the refresh token are in the secret store and nowhere else, and the
// access token is nowhere at all: not in a file, a line, the address shown, an error, a setting or a finding.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { CalendarReader } from '../../../src/contracts/calendar.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { SLUG } from '../../wizard/calendar-support.js';
import { type GoogleRig, googleRig } from '../../wizard/google-support.js';
import { files, secretsEnv } from '../../wizard/setup-support.js';
import { failure, signal, WINDOW } from './google-rig.js';

let rig: GoogleRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const CLIENT = 'MARKER-client-5102';
const REFRESH = 'MARKER-refresh-7731';
const ACCESS = 'MARKER-access-9046';

it('tokens are secrets', async () => {
  rig = await googleRig();
  const { setup, google } = rig;
  const said: string[] = [];
  google.clientSecret = CLIENT;
  google.refreshToken = REFRESH;
  google.nextAccess = () => ACCESS;
  const type = async (): Promise<number> => {
    const run = await (rig as GoogleRig).setUp(async (address, provider) => {
      const reply = await provider.sayYes(address);
      said.push(address, reply.url, await reply.text(), JSON.stringify([...reply.headers]));
    });
    said.push(run.out, run.err, ...run.prompter.shown, ...run.prompter.problems, ...run.questions);
    return run.code;
  };
  const echo = { status: 400, body: `${CLIENT} ${REFRESH} ${ACCESS}` };

  // Refused by the provider after the browser, refused at the first read, then set up.
  google.tokenAnswers = [echo];
  expect(await type()).toBe(1);
  google.pageAnswers = [{ ...echo, status: 500 }];
  expect(await type()).toBe(1);
  expect(secretsEnv(setup.home)).not.toContain('MARKER-');
  expect(await type()).toBe(0);

  const runtime = setup.mechanism.open(setup.home);
  try {
    const opened = await runtime.resolver.get(SLUG, 'calendar');
    if (!opened.ok) throw new Error(opened.reason);
    const calendar = opened.instance as CalendarReader;
    google.tokenAnswers = [echo];
    said.push((await failure(calendar.list(WINDOW, signal()))).said);
    await calendar.list(WINDOW, signal());
    for (const status of [401, 403, 500]) {
      google.pageAnswers = [
        { ...echo, status },
        { ...echo, status },
      ];
      said.push((await failure(calendar.list(WINDOW, signal()))).said);
      google.pageAnswers = [];
    }
  } finally {
    await runtime.close();
  }
  said.push(JSON.stringify(await setup.mechanism.doctor(setup.home)), (await setup.run(['doctor'])).out);
  said.push(JSON.stringify(await setup.audit(SLUG)), JSON.stringify(await setup.settings(SLUG)));

  const env = secretsEnv(setup.home);
  expect(env).toContain(CLIENT);
  expect(env).toContain(REFRESH);
  expect(env).not.toContain(ACCESS);
  const holding = files(setup.home).filter((rel) => readFileSync(join(setup.home, rel)).includes('MARKER-'));
  expect(holding).toEqual([SECRETS_FILE]);
  expect(said.join('\n')).not.toContain('MARKER-');
});
