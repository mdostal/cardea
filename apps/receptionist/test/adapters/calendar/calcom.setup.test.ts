// D4.5: refused key says the key was refused and stores nothing; self-hosted private address asks for yes in terminal and stores nothing when declined.
import { afterEach, expect, it } from 'vitest';
import {
  CALCOM_API_KEY_SECRET,
  CALCOM_BASE_URL_FIELD,
  CALENDAR_CALCOM_ID,
  calendarCalcomDescriptor,
} from '../../../src/adapters/calendar/calcom/index.js';
import { fakeCalcom } from '../../support/fake-calcom-calendar.js';
import { CALENDAR_WIZARD, calendarRig, DESK, SLUG } from '../../wizard/calendar-support.js';
import { secretsEnv } from '../../wizard/setup-support.js';

let closeAll: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeAll?.();
  closeAll = undefined;
});

it('says the key was refused and stores nothing when Cal.com returns 401', async () => {
  const calcom = await fakeCalcom([], { apiKey: 'calcom-test-key-expected_key' });
  const rig = await calendarRig([calendarCalcomDescriptor({ fetchImpl: calcom.fetchImpl })]);
  closeAll = async () => {
    await rig.close();
    await calcom.close();
  };

  const run = await rig.atTerminal(
    CALENDAR_WIZARD,
    {
      'adapters.calendar': CALENDAR_CALCOM_ID,
      [`${CALENDAR_CALCOM_ID}.${CALCOM_API_KEY_SECRET}`]: 'calcom-test-key-wrong_key',
      'meetings.invite_address': DESK,
    },
    true,
  );

  expect(run.code).toBe(1);
  expect(run.err).toMatch(/refused/i);
  expect(secretsEnv(rig.setup.home)).not.toContain('calcom-test-key-wrong_key');
  const settings = await rig.setup.settings(SLUG);
  expect((settings.adapters as Record<string, unknown>).calendar).toBeNull();
});

it('asks for a yes in the terminal for a private self-hosted address and stores nothing when declined', async () => {
  const privateBaseUrl = 'https://127.0.0.1:8443';
  const calcom = await fakeCalcom([], { apiKey: 'calcom-test-key-local_key', baseUrl: privateBaseUrl });
  const rig = await calendarRig([calendarCalcomDescriptor({ fetchImpl: calcom.fetchImpl })]);
  closeAll = async () => {
    await rig.close();
    await calcom.close();
  };

  // Review is agreed to; the private-network address itself is declined.
  const run = await rig.atTerminal(
    CALENDAR_WIZARD,
    {
      'adapters.calendar': CALENDAR_CALCOM_ID,
      [`${CALENDAR_CALCOM_ID}.${CALCOM_API_KEY_SECRET}`]: 'calcom-test-key-local_key',
      [`${CALENDAR_CALCOM_ID}.${CALCOM_BASE_URL_FIELD}`]: privateBaseUrl,
      'meetings.invite_address': DESK,
    },
    [true, false],
  );

  expect(run.code).toBe(1);
  expect(run.questions.at(-1)).toMatch(/on this machine or a private network/);
  expect(run.err).toMatch(/private or loopback host/);
  expect(secretsEnv(rig.setup.home)).not.toContain('calcom-test-key-local_key');
  const settings = await rig.setup.settings(SLUG);
  expect((settings.adapters as Record<string, unknown>).calendar).toBeNull();
});
