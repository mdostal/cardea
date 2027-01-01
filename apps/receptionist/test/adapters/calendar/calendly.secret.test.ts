// D4.11: Given a token with a marker and one without a scope, When setup, reads and doctor run,
// Then the marker is only in the secret store and the missing scope is named.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CALENDAR_CALENDLY_ID,
  CALENDLY_TOKEN_SECRET,
  CalendlyScopeError,
  calendarCalendlyDescriptor,
} from '../../../src/adapters/calendar/calendly/index.js';
import type { CalendarReader } from '../../../src/contracts/calendar.js';
import { fakeCalendly } from '../../support/fake-calendly-calendar.js';
import { SECRETS_FILE } from '../../support/secrets-file.js';
import { CALENDAR_WIZARD, calendarRig, DESK, SLUG } from '../../wizard/calendar-support.js';
import { files, secretsEnv } from '../../wizard/setup-support.js';
import { failure, signal, WINDOW } from './calendly-rig.js';

const MARKER = 'MARKER-calendly-pat-8841';

let closeRig: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeRig?.();
  closeRig = undefined;
});

describe('calendar.calendly secret handling and missing scopes (D4.11)', () => {
  it('keeps the token marker only in the secret store and names missing scopes on 403', async () => {
    const calendly = fakeCalendly();
    calendly.token = MARKER;

    const rig = await calendarRig([calendarCalendlyDescriptor({ fetchImpl: calendly.fetchImpl })]);
    closeRig = () => rig.close();
    const { setup } = rig;

    const said: string[] = [];
    const runWizard = async () => {
      const run = await rig.atTerminal(CALENDAR_WIZARD, {
        'adapters.calendar': CALENDAR_CALENDLY_ID,
        [`${CALENDAR_CALENDLY_ID}.${CALENDLY_TOKEN_SECRET}`]: MARKER,
        'meetings.invite_address': DESK,
      });
      said.push(run.out, run.err, ...run.prompter.shown, ...run.prompter.problems, ...run.questions);
      return run;
    };

    // 1. Setup with a token missing `scheduled_events:read` fails and names the missing scope.
    calendly.missingScopes = ['scheduled_events:read'];
    const failedSetup = await runWizard();
    expect(failedSetup.code).toBe(1);
    const setupOutput = [failedSetup.out, failedSetup.err, ...failedSetup.prompter.problems].join('\n');
    expect(setupOutput).toContain('scheduled_events:read');
    expect(secretsEnv(setup.home)).not.toContain(MARKER);

    // 2. Setup with both scopes succeeds and stores the marker only in secrets.env.
    calendly.missingScopes = [];
    const okSetup = await runWizard();
    expect(okSetup.code).toBe(0);

    // 3. Reads: missing scope throws CalendlyScopeError naming the scope, never echoing the marker.
    const runtime = setup.mechanism.open(setup.home);
    try {
      const opened = await runtime.resolver.get(SLUG, 'calendar');
      if (!opened.ok) throw new Error(opened.reason);
      const calendar = opened.instance as CalendarReader;

      calendly.missingScopes = ['users:read'];
      const scopeErr = await calendar.list(WINDOW, signal()).catch((e: unknown) => e);
      expect(scopeErr).toBeInstanceOf(CalendlyScopeError);
      expect((scopeErr as CalendlyScopeError).reason).toBe('unauthorised');
      expect((scopeErr as CalendlyScopeError).missingScopes).toEqual(['users:read']);
      expect((scopeErr as Error).message).toContain('users:read');
      said.push((scopeErr as Error).message);

      calendly.missingScopes = [];
      calendly.meAnswers = [{ status: 500, body: `error echoing ${MARKER}` }];
      said.push((await failure(calendar.list(WINDOW, signal()))).said);
    } finally {
      await runtime.close();
    }

    // 4. Doctor runs offline and never leaks the marker.
    const findings = await setup.mechanism.doctor(setup.home);
    const cliDoctor = await setup.run(['doctor']);
    said.push(JSON.stringify(findings), cliDoctor.out, cliDoctor.err);
    said.push(JSON.stringify(await setup.audit(SLUG)), JSON.stringify(await setup.settings(SLUG)));

    expect(secretsEnv(setup.home)).toContain(MARKER);
    const holding = files(setup.home).filter((rel) => readFileSync(join(setup.home, rel)).includes(MARKER));
    expect(holding).toEqual([SECRETS_FILE]);
    expect(said.join('\n')).not.toContain(MARKER);
  });
});
