// J3.46: the two routes of a join answer the carrier only, and only about a call this channel placed.
import { describe, expect, it } from 'vitest';
import { OTHER_AUTH_TOKEN, type SendOptions } from '../support/fake-carrier.js';
import { dialRig, SETTLE_SECONDS, settle } from './meeting-rig.js';

const FORGED: [string, SendOptions][] = [
  ['a signature of another account', { token: OTHER_AUTH_TOKEN }],
  ['no signature', { signature: null }],
  ['a made-up signature', { signature: 'bm90LWEtc2lnbmF0dXJl' }],
];

describe('joining a meeting by phone: who may ask (J3.46)', () => {
  it('only the carrier, only our call', async () => {
    const rig = dialRig();
    const joining = rig.join();
    await settle();
    const call = rig.twilio.last();
    const voiceUrl = String(call.request.Url);
    const statusUrl = String(call.request.StatusCallback);
    const form = (CallSid: string, CallStatus: string) => ({ CallSid, CallStatus, Direction: 'outbound-api' });

    for (const [what, opts] of FORGED) {
      expect((await rig.carrier.postTo(voiceUrl, form(call.sid, 'in-progress'), opts)).status, what).toBe(403);
      expect((await rig.carrier.postTo(statusUrl, form(call.sid, 'completed'), opts)).status, what).toBe(403);
    }
    // Signed by the carrier, about a call this channel did not place: another call id, or no such leg.
    const another = voiceUrl.replace(/leg=.*/, 'leg=0000000000000000000000');
    const signedButNotOurs: [string, string][] = [
      [another, call.sid],
      [voiceUrl.replace(/\?.*/, ''), call.sid],
      [statusUrl.replace(/leg=.*/, 'leg=0000000000000000000000'), call.sid],
      [voiceUrl, 'call-outbound-9999'],
      [statusUrl, 'call-outbound-9999'],
    ];
    for (const [url, sid] of signedButNotOurs) {
      const answer = await rig.carrier.postTo(url, form(sid, url === statusUrl ? 'completed' : 'in-progress'));
      expect(answer, `${url} for ${sid}`).toMatchObject({ status: 403, body: '' });
    }
    // Nothing changed: the call is still being placed, and the carrier's own request is answered.
    expect(joining.state.settled).toBe(0);
    expect(rig.twilio.hangUps()).toBe(0);
    const relay = await call.pickUp();

    // In the meeting the same holds for every later step.
    for (const [what, opts] of FORGED) {
      for (const step of ['relay-end', 'dial-result', 'whisper']) {
        const answer = await rig.carrier.postTo(`${voiceUrl}&step=${step}`, form(call.sid, 'in-progress'), opts);
        expect(answer.status, `${step}, ${what}`).toBe(403);
      }
    }
    expect((await rig.carrier.postTo(`${voiceUrl}&step=unknown`, form(call.sid, 'in-progress'))).status).toBe(403);
    expect(relay.isOpen()).toBe(true);
    expect(relay.sent).toEqual([]);
    await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    expect(joining.state.result?.state).toBe('joined');

    // Once the call is over, its own late requests end quietly; everyone else's are refused as before.
    await rig.channel.leave('meeting-0000-0001', 'operator');
    await settle(10);
    const late = await rig.carrier.postTo(voiceUrl, form(call.sid, 'in-progress'));
    expect(late.twiml?.children.map((node) => node.name)).toEqual(['Hangup']);
    expect((await rig.carrier.postTo(statusUrl, form(call.sid, 'completed'))).status).toBe(204);
    expect((await rig.carrier.postTo(voiceUrl, form('call-outbound-9999', 'in-progress'))).status).toBe(403);
    await rig.stop();
  });

  it('a relay socket opens for a call that is expected only', async () => {
    const rig = dialRig();
    rig.join();
    await settle();
    const call = rig.twilio.last();
    const answered = await call.answer();
    await call.connect();
    // A second socket for the same call is turned away; the first stays.
    const first = answered.relay;
    const second = await answered.connect();
    expect(second.isOpen()).toBe(false);
    expect(second.sent).toEqual([]);
    expect(first?.isOpen()).toBe(true);
    await rig.stop();
  });
});
