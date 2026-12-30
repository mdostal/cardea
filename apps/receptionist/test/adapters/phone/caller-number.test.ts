// PANT-3747 (D157): the two numbers of a call are read only from a request whose signature holds and handed to the
// host in `ends`, in E.164. A withheld caller, and the numbers a carrier sends in place of a hidden one, give null, and
// two such callers are never taken for the same person. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import { callerNumberOf, storedEnds } from '../../../src/contracts/caller-number.js';
import { eventually, OTHER_AUTH_TOKEN } from '../../support/fake-carrier.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

const OWN = '+14155550103';
const CALLER = '+14155550123';

describe('the numbers of a Twilio call (PANT-3747)', () => {
  it('carries both of a signed call, null for a withheld one, and opens nothing for a forged one', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { carrier } = phoneRig({ host, settings: { maxConcurrentCalls: 20 } });
    const cases: Array<{ sent: string; from: string | null }> = [
      { sent: CALLER, from: CALLER },
      { sent: 'anonymous', from: null },
      { sent: '', from: null },
      // RESTRICTED and ANONYMOUS as a phone's keys spell them.
      { sent: '+7378742833', from: null },
      { sent: '+266696687', from: null },
      { sent: '+266696687', from: null },
    ];
    for (const [index, { sent, from }] of cases.entries()) {
      const call = await carrier.call({ from: sent, to: OWN });
      await call.connect();
      await eventually(() => host.sessions.length === index + 1);
      expect(host.sessions[index]?.init.ends, sent).toMatchObject({ from, to: OWN });
    }
    const hidden = host.sessions.slice(1).map((session) => session.init.contact.contactId);
    expect(new Set(hidden).size).toBe(hidden.length);

    const forged = await carrier.call({ from: CALLER, to: OWN, send: { token: OTHER_AUTH_TOKEN } });
    expect(forged.answer.status).toBe(403);
    expect(host.sessions).toHaveLength(cases.length);
  });
});

describe('what is stored of them (PANT-3747)', () => {
  it('keeps the caller and the line id, never the dialled number, and a failed look-up leaves the line out', async () => {
    expect(await storedEnds({ from: CALLER, to: OWN, line: Promise.resolve('ln_a1') })).toEqual({
      from: CALLER,
      line: 'ln_a1',
    });
    expect(await storedEnds({ from: null, to: OWN, line: Promise.reject(new Error('gone')) })).toEqual({ from: null });
    expect(await storedEnds(undefined)).toBeUndefined();
  });

  it('reads one number however it is written, and nothing that is no number', () => {
    expect(callerNumberOf(' +1 (415) 555-0123 ')).toBe(CALLER);
    for (const none of [undefined, null, '', 'sip:guest@example.com', '555', '+266696687']) {
      expect(callerNumberOf(none), String(none)).toBeNull();
    }
  });
});
