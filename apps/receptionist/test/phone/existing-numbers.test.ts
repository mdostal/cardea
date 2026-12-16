// S11.12 (s11-one-phone): an old line becomes forward-verified only when the test call placed to it
// comes back to the receptionist. The fake carrier "forwards" a line by delivering the test call to
// the receptionist's phone channel, which records the arrival as the running service does. No
// network: the carrier, the channel and the clock are the repo's fakes.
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
  type ForwardTestDeps,
  forwardingSteps,
  listExistingNumbers,
  recordForwardArrival,
  startPort,
  verifyCommand,
  verifyExistingNumber,
} from '../../src/phone/existing-numbers.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { phoneRig } from '../adapters/phone/helpers.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug as toSlug } from '../store/fixtures.js';
import { findAll } from '../support/fake-carrier.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { FAKE_NUMBER } from '../support/fake-relay.js';

// Fictional numbers only (555-01xx and the UK drama range).
const OLD_LINE = '+12025550142';
const OTHER_LINE = '+442079460999';

/** A carrier double: it forwards only the lines switched on, back to the receptionist's number. */
function fakeCarrier(store: Store, arrive: (store: Store) => Promise<boolean> = (s) => recordForwardArrival(s)) {
  const forwarded = new Set<string>();
  const placed: string[] = [];
  let failing = false;
  const deps: ForwardTestDeps = {
    async placeTestCall(to) {
      placed.push(to);
      if (failing) return { ok: false, reason: 'the carrier refused the call' };
      if (forwarded.has(to)) await arrive(store);
      return { ok: true };
    },
    sleep: async () => {},
    waitMs: 3,
  };
  return {
    deps,
    placed,
    forward: (e164: string) => forwarded.add(e164),
    fail: () => {
      failing = true;
    },
  };
}

describe('existing numbers (S11.12)', () => {
  let h: FakeInstall;
  let file: Awaited<ReturnType<typeof openReceptionistFile>>;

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

    const carrier = fakeCarrier(file.store);
    // Forwarding not on yet: the call is placed but never comes back.
    const missed = await verifyExistingNumber(file.store, SLUG, OLD_LINE, carrier.deps);
    expect(carrier.placed).toEqual([OLD_LINE]);
    expect(missed.result).toBe('not_reached');
    expect(missed.number.state).toBe('forward_pending');
    expect(missed.number.last_test_result).toBe('not_reached');
    expect(missed.next.join('\n')).toContain(verifyCommand(SLUG, OLD_LINE));

    // The operator turns the forward on; the next test comes back.
    carrier.forward(OLD_LINE);
    const reached = await verifyExistingNumber(file.store, SLUG, OLD_LINE, carrier.deps);
    expect(reached.result).toBe('reached');
    expect(reached.number).toMatchObject({
      state: 'forward_verified',
      verified_by: 'forward',
      last_test_result: 'reached',
    });
    expect(reached.next).toEqual([]);
  });

  it('a call that cannot be placed leaves the line pending and names the next step', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    const carrier = fakeCarrier(file.store);
    carrier.forward(OLD_LINE);
    carrier.fail();
    const out = await verifyExistingNumber(file.store, SLUG, OLD_LINE, carrier.deps);
    expect(out.result).toBe('call_failed');
    expect(out.number.state).toBe('forward_pending');
    expect(out.detail).toContain('the carrier refused the call');
    expect(out.next.at(-1)).toBe(`Then run: ${verifyCommand(SLUG, OLD_LINE)}`);
  });

  it('an arrival with no test waiting proves nothing, and an old arrival does not count for a new test', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    // A call from the receptionist's own number with no test running (a spoofed caller ID, say).
    expect(await recordForwardArrival(file.store)).toBe(false);
    const carrier = fakeCarrier(file.store);
    const out = await verifyExistingNumber(file.store, SLUG, OLD_LINE, carrier.deps);
    expect(out.result).toBe('not_reached');
    expect((await listExistingNumbers(file.store))[0]?.state).toBe('forward_pending');
  });

  it('a test that came back marks only the line being tested', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await addExistingNumber(file.store, { e164: OTHER_LINE });
    const carrier = fakeCarrier(file.store);
    carrier.forward(OTHER_LINE);
    await verifyExistingNumber(file.store, SLUG, OTHER_LINE, carrier.deps);
    const states = Object.fromEntries((await listExistingNumbers(file.store)).map((n) => [n.e164, n.state]));
    expect(states).toEqual({ [OLD_LINE]: 'forward_pending', [OTHER_LINE]: 'forward_verified' });
  });

  it('refuses a second test while one is waiting, so an arrival cannot be credited to the wrong line', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await addExistingNumber(file.store, { e164: OTHER_LINE });
    const carrier = fakeCarrier(file.store);
    carrier.forward(OLD_LINE);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let placing!: () => void;
    const placed = new Promise<void>((resolve) => {
      placing = resolve;
    });
    const first = verifyExistingNumber(file.store, SLUG, OLD_LINE, {
      ...carrier.deps,
      async placeTestCall(to) {
        placing();
        await held;
        return carrier.deps.placeTestCall(to);
      },
    });
    await placed;
    const second = verifyExistingNumber(file.store, SLUG, OTHER_LINE, carrier.deps);
    await expect(second).rejects.toBeInstanceOf(ExistingNumberRefusal);
    await expect(second).rejects.toThrow(verifyCommand(SLUG, OTHER_LINE));
    release();
    expect((await first).result).toBe('reached');
    // Once the first test finished, the next one runs.
    expect((await verifyExistingNumber(file.store, SLUG, OTHER_LINE, carrier.deps)).result).toBe('not_reached');
    const states = Object.fromEntries((await listExistingNumbers(file.store)).map((n) => [n.e164, n.state]));
    expect(states).toEqual({ [OLD_LINE]: 'forward_verified', [OTHER_LINE]: 'forward_pending' });
  });

  it('the forwarded test call is answered by the phone channel, recorded, and never screened as a caller', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    const rig = phoneRig({
      settings: { numberE164: FAKE_NUMBER },
      forwardTestArrived: () => recordForwardArrival(file.store),
    });
    try {
      const answers: string[] = [];
      const carrier = fakeCarrier(file.store, async () => {
        // The old line forwards: the call arrives at the receptionist's number from its own number.
        const call = await rig.carrier.call({ from: FAKE_NUMBER, to: FAKE_NUMBER });
        const twiml = call.answer.twiml;
        answers.push(...(twiml ? findAll(twiml, 'Say').map((s) => s.text ?? '') : []));
        expect(twiml?.children.map((c) => c.name)).toEqual(['Say', 'Hangup']);
        return true;
      });
      carrier.forward(OLD_LINE);
      const out = await verifyExistingNumber(file.store, SLUG, OLD_LINE, carrier.deps);
      expect(answers).toEqual([FORWARD_TEST_LINE]);
      expect(out.number.state).toBe('forward_verified');
      expect(rig.outcomes).toEqual([]);

      // With no test waiting, a call from the same number is an ordinary call and gets no test answer.
      const ordinary = await rig.carrier.call({ from: FAKE_NUMBER, to: FAKE_NUMBER });
      expect(ordinary.answer.twiml?.children.map((c) => c.name)).not.toEqual(['Say', 'Hangup']);
    } finally {
      await rig.stop();
    }
  });

  it('a port is proven by the carrier account owning the number', async () => {
    await addExistingNumber(file.store, { e164: OLD_LINE });
    await startPort(file.store, OLD_LINE);
    let owns = false;
    const deps: ForwardTestDeps = { ...fakeCarrier(file.store).deps, carrierOwns: async () => owns };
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
    const forwarded = new Set<string>();
    const existingNumbers: ExistingNumberServices = {
      line: async () => ({ adapterId: 'numbers.plivo', e164: FAKE_NUMBER }),
      async placeTestCall(home, slug, to) {
        if (forwarded.has(to)) {
          const own = await openReceptionistFile(home, slug);
          try {
            await recordForwardArrival(own.store);
          } finally {
            await own.close();
          }
        }
        return { ok: true };
      },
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

      // Verify waits for the test call; the API returns once it is known.
      forwarded.add(OLD_LINE);
      const verify = await post('numbers.existing.verify', { slug: SLUG, number: OLD_LINE });
      expect(verify.statusCode).toBe(200);
      expect(verify.json().data).toMatchObject({ result: 'reached', line: { state: 'forward_verified' } });
    } finally {
      await app.close();
    }
  });
});
