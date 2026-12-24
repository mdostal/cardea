// S13.20 (PANT-3243, D103): the install line's receptionist asks the desk who answers a new call. A
// desk answer for another receptionist redirects the carrier to that receptionist's own voice route,
// which checks the carrier's signature again and screens the call as its own; this channel admits
// nothing for it. No answer, a failing desk, a forged request or the operator's forwarding test leave
// the existing behaviour exactly as it was.
import { digitsOf } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { eventually, FakeCarrier, OTHER_AUTH_TOKEN, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

const DEST_ROUTE = 'zyxwvutsrqponmlkjihgfedcba';
const redirectUrl = `${TEST_PUBLIC_URL}/hooks/${DEST_ROUTE}/voice`;

type Asked = { callSid: string; contactId: string; assurance: string };

describe('S13.20 desk answer on the voice webhook', () => {
  it('redirects to the answering receptionist, admits nothing here, and answers a replay the same', async () => {
    const asked: Asked[] = [];
    const host = createStubHost({ replies: ['Hello.'] });
    const rig = phoneRig({
      host,
      deskAnswer: async (call) => {
        asked.push(call);
        return DEST_ROUTE;
      },
    });
    const call = await rig.carrier.call();
    expect(call.answer.status).toBe(200);
    expect(call.answer.body).toContain(`<Redirect method="POST">${redirectUrl}</Redirect>`);
    expect(call.answer.body).not.toContain('ConversationRelay');
    expect(rig.channel.activeCalls()).toBe(0);
    // The desk sees ids and the carrier's assurance, never the number.
    expect(asked).toHaveLength(1);
    expect(asked[0]?.contactId).toMatch(/^ct_[0-9a-f]{24}$/);
    expect(JSON.stringify(asked)).not.toContain(digitsOf(FAKE_CALLER));
    // The carrier delivers the same webhook again: the same redirect, still nothing admitted here.
    const again = await rig.carrier.post('voice', { CallSid: call.callSid, From: FAKE_CALLER, CallStatus: 'ringing' });
    expect(again.body).toContain(redirectUrl);
    expect(rig.channel.activeCalls()).toBe(0);
    expect(host.sessions).toHaveLength(0);

    // The destination's own route takes the redirected call with its own checks.
    const destHost = createStubHost({ replies: ['Hello.'] });
    const dest = phoneRig({ host: destHost });
    const destCarrier = new FakeCarrier({ handlers: dest.channel.routeHandlers, routeId: DEST_ROUTE });
    const params = { CallSid: call.callSid, From: FAKE_CALLER, CallStatus: 'ringing', Direction: 'inbound' };
    const forged = await destCarrier.postTo(redirectUrl, params, { token: OTHER_AUTH_TOKEN });
    expect(forged.status).toBe(403);
    const taken = await destCarrier.postTo(redirectUrl, params);
    expect(taken.status).toBe(200);
    expect(taken.body).toContain('ConversationRelay');
    expect(dest.channel.activeCalls()).toBe(1);
    await rig.stop();
    await dest.stop();
  });

  it('screens the call itself when the desk answers with this receptionist, nothing, or fails', async () => {
    const answers: Array<() => Promise<string | undefined>> = [
      async () => undefined,
      async () => {
        throw new Error('desk down');
      },
    ];
    for (const answer of answers) {
      const host = createStubHost({ replies: ['Hello.'] });
      const rig = phoneRig({ host, deskAnswer: answer });
      const call = await rig.carrier.call();
      expect(call.answer.body).toContain('ConversationRelay');
      expect(call.answer.body).not.toContain('Redirect');
      await call.connect();
      await eventually(() => host.sessions.length === 1);
      await rig.stop();
    }
    // Its own route id is never a redirect target.
    const self = phoneRig({ deskAnswer: async () => self.carrier.routeId });
    const call = await self.carrier.call();
    expect(call.answer.body).toContain('ConversationRelay');
    await self.stop();
  });

  it('never asks the desk for a forged request or the forwarding test', async () => {
    let asked = 0;
    const rig = phoneRig({
      deskAnswer: async () => {
        asked++;
        return DEST_ROUTE;
      },
      forwardTestArrived: async (call) => call.forwardedFrom === '+15555550199',
    });
    const forged = await rig.carrier.call({ send: { token: OTHER_AUTH_TOKEN } });
    expect(forged.answer.status).toBe(403);
    const test = await rig.carrier.call({ extra: { ForwardedFrom: '+15555550199' } });
    expect(test.answer.body).not.toContain('Redirect');
    expect(asked).toBe(0);
    await rig.stop();
  });

  it('keeps single-owner mode with no desk port', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const rig = phoneRig({ host });
    const call = await rig.carrier.call();
    expect(call.answer.body).toContain('ConversationRelay');
    expect(rig.channel.activeCalls()).toBe(1);
    await rig.stop();
  });
});
