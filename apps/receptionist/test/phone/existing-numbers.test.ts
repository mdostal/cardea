// S11.12 (s11-one-phone): an old line becomes forward-verified only when the test call to it comes
// back to the receptionist. Cardea places no call for the test (J3.50: its only outbound call is the
// meeting dial-in): verify opens a test window, the operator calls the old line from the phone they
// named, and the receptionist's phone channel tells that forwarded call apart. No network: the
// carrier, the channel and the clock are the repo's fakes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FORWARD_TEST_LINE } from '../../src/adapters/channel/phone-twilio/handlers.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { ExistingNumberServices } from '../../src/operations/types.js';
import {
  addExistingNumber,
  ExistingNumberRefusal,
  forwardingSteps,
  listExistingNumbers,
  recordForwardArrival,
  startPort,
  TEST_WAIT_MS,
  verifyCommand,
  verifyExistingNumber,
} from '../../src/phone/existing-numbers.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { phoneRig } from '../adapters/phone/helpers.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug as toSlug } from '../store/fixtures.js';
import { findAll } from '../support/fake-carrier.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { FAKE_NUMBER } from '../support/fake-relay.js';

// Fictional numbers only (555-01xx and the UK drama range).
const OLD_LINE = '+12025550142';
const OTHER_LINE = '+442079460999';
const OPERATOR_PHONE = '+14155550122';
const STRANGER = '+14155550177';

const T0 = new Date('2026-12-14T10:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const test = (now = T0) => ({ from: OPERATOR_PHONE, own: FAKE_NUMBER, now: () => now });

describe('existing numbers (S11.12)', () => {
  let h: FakeInstall;
  let file: Awaited<ReturnType<typeof openReceptionistFile>>;
  const states = async (now = T0) =>
    Object.fromEntries((await listExistingNumbers(file.store, now)).map((n) => [n.e164, n.state]));

  beforeEach(async () => {
    h = fakeInstall();
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    file = await openReceptionistFile(h.home, toSlug(SLUG));
  });

  afterEach(async () => {
    await file.close();
    await h.close();
  });

  it('starts forward-pending and becomes forward-verified only when the test call reaches the receptionist', async () => {
    const { number, added } = await addExistingNumber(file.store, {
      e164: OLD_LINE,
      label: 'Old desk',
      carrier: 'gsm',
    });
    expect(added).toBe(true);
    expect(number.state).toBe('forward_pending');

    // Verify opens the test and tells the operator which call to make; nothing is proven yet.
    const open = await verifyExistingNumber(file.store, SLUG, OLD_LINE, test());
    expect(open.result).toBe('waiting');
    expect(open.number.state).toBe('forward_pending');
    expect(open.next[0]).toBe(
      `Now call ${OLD_LINE} from ${OPERATOR_PHONE}. Keep the receptionist running (cardea start) so it can answer.`,
    );

    // Forwarding not on yet: the call never comes back, and the window runs out.
    expect(await states(at(TEST_WAIT_MS + 1))).toEqual({ [OLD_LINE]: 'forward_pending' });
    const [missed] = await listExistingNumbers(file.store, at(TEST_WAIT_MS + 1));
    expect(missed?.last_test_result).toBe('not_reached');
    // A late arrival proves nothing.
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE }, at(TEST_WAIT_MS + 2))).toBe(false);

    // The operator turns the forward on and tests again; the call comes back.
    const later = at(TEST_WAIT_MS * 2);
    await verifyExistingNumber(file.store, SLUG, OLD_LINE, test(later));
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE, forwardedFrom: OLD_LINE }, later)).toBe(true);
    const [reached] = await listExistingNumbers(file.store, later);
    expect(reached).toMatchObject({ state: 'forward_verified', verified_by: 'forward', last_test_result: 'reached' });
    // The test is closed: the same phone calling again is an ordinary call.
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE }, later)).toBe(false);
  });

  it('only the named phone, forwarded by this line where the carrier says, counts', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await verifyExistingNumber(file.store, SLUG, OLD_LINE, test());
    // Someone else calling the receptionist while the test is open.
    expect(await recordForwardArrival(file.store, { from: STRANGER }, T0)).toBe(false);
    expect(await recordForwardArrival(file.store, { from: undefined }, T0)).toBe(false);
    // The operator's phone, but forwarded by some other line.
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE, forwardedFrom: '+12025550199' }, T0)).toBe(
      false,
    );
    expect(await states()).toEqual({ [OLD_LINE]: 'forward_pending' });
    // A national ForwardedFrom still names the old line.
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE, forwardedFrom: '2025550142' }, T0)).toBe(
      true,
    );
    expect(await states()).toEqual({ [OLD_LINE]: 'forward_verified' });
  });

  it('an arrival with no test open proves nothing', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE, forwardedFrom: OLD_LINE }, T0)).toBe(false);
    expect(await states()).toEqual({ [OLD_LINE]: 'forward_pending' });
  });

  it('refuses a test with no calling phone, from the old line itself or from the own number', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    const refused = (deps: Parameters<typeof verifyExistingNumber>[3]) =>
      verifyExistingNumber(file.store, SLUG, OLD_LINE, deps);
    await expect(refused({ own: FAKE_NUMBER })).rejects.toThrow(verifyCommand(SLUG, OLD_LINE));
    await expect(refused({ own: FAKE_NUMBER, from: OLD_LINE })).rejects.toBeInstanceOf(ExistingNumberRefusal);
    await expect(refused({ own: FAKE_NUMBER, from: FAKE_NUMBER })).rejects.toBeInstanceOf(ExistingNumberRefusal);
    await expect(refused({ from: OPERATOR_PHONE })).rejects.toThrow('has no number of its own yet');
  });

  it('refuses a second test while one is open, so an arrival cannot be credited to the wrong line', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await addExistingNumber(file.store, { e164: OTHER_LINE });
    await verifyExistingNumber(file.store, SLUG, OLD_LINE, test());
    const second = verifyExistingNumber(file.store, SLUG, OTHER_LINE, test());
    await expect(second).rejects.toBeInstanceOf(ExistingNumberRefusal);
    await expect(second).rejects.toThrow(verifyCommand(SLUG, OTHER_LINE));
    // The same line may restart its own test.
    expect((await verifyExistingNumber(file.store, SLUG, OLD_LINE, test())).result).toBe('waiting');
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE }, T0)).toBe(true);
    // Once the first test closed, the next one opens, and its arrival marks only its own line.
    expect((await verifyExistingNumber(file.store, SLUG, OTHER_LINE, test())).result).toBe('waiting');
    expect(await states()).toEqual({ [OLD_LINE]: 'forward_verified', [OTHER_LINE]: 'forward_pending' });
    expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE }, T0)).toBe(true);
    expect(await states()).toEqual({ [OLD_LINE]: 'forward_verified', [OTHER_LINE]: 'forward_verified' });
  });

  it('a failed re-test of a verified line puts it back to forward-pending', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await verifyExistingNumber(file.store, SLUG, OLD_LINE, test());
    await recordForwardArrival(file.store, { from: OPERATOR_PHONE }, T0);
    const later = at(TEST_WAIT_MS * 2);
    await verifyExistingNumber(file.store, SLUG, OLD_LINE, test(later));
    expect(await states(later)).toEqual({ [OLD_LINE]: 'forward_verified' });
    expect(await states(at(TEST_WAIT_MS * 3 + 1))).toEqual({ [OLD_LINE]: 'forward_pending' });
  });

  it('the forwarded test call is answered by the phone channel, recorded, and never screened as a caller', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    const rig = phoneRig({
      settings: { numberE164: FAKE_NUMBER },
      forwardTestArrived: (call) => recordForwardArrival(file.store, call),
    });
    try {
      // A stranger calling while the test is open is screened as usual.
      await verifyExistingNumber(file.store, SLUG, OLD_LINE, test(new Date()));
      const stranger = await rig.carrier.call({ from: STRANGER, to: FAKE_NUMBER });
      expect(stranger.answer.twiml?.children.map((c) => c.name)).not.toEqual(['Say', 'Hangup']);

      // The old line forwards the operator's call: it arrives from the operator's phone.
      const call = await rig.carrier.call({
        from: OPERATOR_PHONE,
        to: FAKE_NUMBER,
        extra: { ForwardedFrom: OLD_LINE },
      });
      const twiml = call.answer.twiml;
      expect(twiml?.children.map((c) => c.name)).toEqual(['Say', 'Hangup']);
      expect(twiml ? findAll(twiml, 'Say').map((s) => s.text ?? '') : []).toEqual([FORWARD_TEST_LINE]);
      expect(await states(new Date())).toEqual({ [OLD_LINE]: 'forward_verified' });

      // With no test open, a call from the same phone is an ordinary call and gets no test answer.
      const ordinary = await rig.carrier.call({ from: OPERATOR_PHONE, to: FAKE_NUMBER });
      expect(ordinary.answer.twiml?.children.map((c) => c.name)).not.toEqual(['Say', 'Hangup']);
    } finally {
      await rig.stop();
    }
  });

  it('a port is proven by the carrier account owning the number', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await startPort(file.store, OLD_LINE);
    let owns = false;
    const deps = { carrierOwns: async () => owns };
    const pending = await verifyExistingNumber(file.store, SLUG, OLD_LINE, deps);
    expect(pending.result).toBe('port_pending');
    expect(pending.number.state).toBe('porting');
    owns = true;
    const done = await verifyExistingNumber(file.store, SLUG, OLD_LINE, deps);
    expect(done.result).toBe('port_complete');
    expect(done.number).toMatchObject({ state: 'ported', verified_by: 'port' });
  });

  it("refuses the receptionist's own number as an old line, and shows the carrier's forwarding code", async () => {
    await expect(addExistingNumber(file.store, { e164: FAKE_NUMBER, own: FAKE_NUMBER })).rejects.toBeInstanceOf(
      ExistingNumberRefusal,
    );
    expect(forwardingSteps('gsm', FAKE_NUMBER)[0]).toContain(`**21*${FAKE_NUMBER}#`);
    expect(forwardingSteps('verizon', FAKE_NUMBER)[0]).toContain('*72');
  });

  it('list, add and verify work over the operator API, with the label as untrusted data', async () => {
    const existingNumbers: ExistingNumberServices = {
      line: async () => ({ adapterId: 'numbers.plivo', e164: FAKE_NUMBER }),
      carrierOwns: async () => false,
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
    const post = (op: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${op}`, headers: bearer(TOKEN), payload });
    try {
      const add = await post('numbers.existing.add', {
        slug: SLUG,
        number: OLD_LINE,
        label: 'Old desk',
        carrier: 'gsm',
      });
      expect(add.statusCode).toBe(200);
      expect(add.json().data).toMatchObject({ added: true, line: { state: 'forward_pending' } });
      expect(add.json().data.steps[0]).toContain(`**21*${FAKE_NUMBER}#`);

      const list = await post('numbers.existing.list', { slug: SLUG });
      expect(list.json().data).toMatchObject({ own_number: FAKE_NUMBER, numbers: [{ number: OLD_LINE }] });
      expect(JSON.stringify(list.json().untrusted)).toContain('Old desk');

      // Verify needs the phone the operator calls from, and returns at once with the test open.
      const unnamed = await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE });
      expect(unnamed.statusCode).toBeGreaterThanOrEqual(400);
      const verify = await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE, from: OPERATOR_PHONE });
      expect(verify.statusCode).toBe(200);
      expect(verify.json().data).toMatchObject({ result: 'waiting', line: { state: 'forward_pending' } });

      // The forwarded call reaches the running service; the list then shows the line proven.
      expect(await recordForwardArrival(file.store, { from: OPERATOR_PHONE })).toBe(true);
      const after = await post('numbers.existing.list', { slug: SLUG });
      expect(after.json().data.numbers[0]).toMatchObject({ state: 'forward_verified', last_test_result: 'reached' });
    } finally {
      await app.close();
    }
  });
});
