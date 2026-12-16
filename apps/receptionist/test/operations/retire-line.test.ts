// S11.15 (s11-one-phone): an old line is retired only after its test passed. Retiring a line that
// has not been proven is refused, and the refusal names the test to run. Through the operator API,
// over a fake install; the operator's forwarded test call is recorded as the running service records
// it. No network.
import type { Response as InjectResponse } from 'light-my-request';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { ExistingNumberServices } from '../../src/operations/types.js';
import { recordForwardArrival } from '../../src/phone/existing-numbers.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug as toSlug } from '../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { FAKE_NUMBER } from '../support/fake-relay.js';

// Fictional numbers only.
const OLD_LINE = '+12025550142';
const OPERATOR_PHONE = '+14155550122';
const VERIFY = `cardea numbers existing verify ${SLUG} ${OLD_LINE}`;

describe('retiring an old line (S11.15)', () => {
  let h: FakeInstall;
  let owned: boolean;
  let post: (op: string, payload: Record<string, unknown>) => Promise<InjectResponse>;
  let close: () => Promise<void>;

  beforeEach(async () => {
    h = fakeInstall();
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    owned = false;
    const existingNumbers: ExistingNumberServices = {
      line: async () => ({ adapterId: 'numbers.plivo', e164: FAKE_NUMBER }),
      carrierOwns: async () => owned,
    };
    const deps = { home: h.home, services: { ...h.services, existingNumbers } };
    const control = { ...deps, approvals: createTerminalApprovals({ ...deps, ops: operations }) };
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, control),
    });
    post = (op, payload) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${op}`, headers: bearer(TOKEN), payload });
    close = () => app.close();
  });

  afterEach(async () => {
    await close();
    await h.close();
  });

  /** Opens the test, then the operator's call comes back through the forwarded old line. */
  const passTest = async () => {
    const open = await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE, from: OPERATOR_PHONE });
    expect(open.json().data).toMatchObject({ result: 'waiting' });
    const file = await openReceptionistFile(h.home, toSlug(SLUG));
    try {
      expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE, forwardedFrom: OLD_LINE })).toBe(true);
    } finally {
      await file.close();
    }
  };

  const state = async () => (await post('numbers.existing.list', { slug: SLUG })).json().data.numbers[0]?.state;

  it('refuses to retire a line that was never tested, naming the test to run', async () => {
    expect((await post('numbers.existing.add', { slug: SLUG, number: OLD_LINE })).statusCode).toBe(200);
    const refused = await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('no passing forwarding test');
    expect(refused.body).toContain(VERIFY);
    expect(await state()).toBe('forward_pending');
  });

  it('allows it once the forwarding test passes', async () => {
    // A test that runs out leaving the line pending is covered in test/phone/existing-numbers.test.ts,
    // where the clock can be moved; here the old line forwards from the start.
    await post('numbers.existing.add', { slug: SLUG, number: OLD_LINE, carrier: 'gsm' });
    // An open test is not a passing one.
    await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE, from: OPERATOR_PHONE });
    expect((await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE })).body).toContain(VERIFY);
    await passTest();
    expect(await state()).toBe('forward_verified');

    const retired = await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE });
    expect(retired.statusCode).toBe(200);
    expect(retired.json().data.line).toMatchObject({ number: OLD_LINE, state: 'retired', verified_by: 'forward' });
    // Retiring again changes nothing.
    expect((await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE })).statusCode).toBe(200);
  });

  it('a line still porting cannot be retired until the carrier account owns it', async () => {
    await post('numbers.existing.add', { slug: SLUG, number: OLD_LINE, how: 'port' });
    expect(await state()).toBe('porting');
    const refused = await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('still being ported');
    expect(refused.body).toContain(VERIFY);

    owned = true;
    const done = await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE });
    expect(done.json().data).toMatchObject({ result: 'port_complete', line: { state: 'ported' } });
    const retired = await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE });
    expect(retired.json().data.line).toMatchObject({ state: 'retired', verified_by: 'port' });
  });

  it('a retired line added again must be proven again before it can be retired', async () => {
    await post('numbers.existing.add', { slug: SLUG, number: OLD_LINE });
    await passTest();
    expect((await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE })).statusCode).toBe(200);
    await post('numbers.existing.add', { slug: SLUG, number: OLD_LINE });
    expect(await state()).toBe('forward_pending');
    const refused = await post('numbers.existing.retire', { slug: SLUG, number: OLD_LINE });
    expect(refused.body).toContain(VERIFY);
  });
});
