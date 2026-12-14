// J3.42: a join is one outbound call, from the receptionist's own number to the meeting's dial-in
// number, with the carrier's time limit set and every address on the receptionist's own public mount.
import { describe, expect, it } from 'vitest';
import { TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../support/fake-carrier.js';
import { BRIDGE_NUMBER, OWN_NUMBER } from '../support/fake-meeting-dial.js';
import { ADMIT_WAIT_SECONDS, dialRig, MAX_MINUTES, SETTLE_SECONDS, settle } from './meeting-rig.js';

describe('joining a meeting by phone: the call (J3.42)', () => {
  it('one bounded call to the dial-in number', async () => {
    const rig = dialRig();
    expect(rig.twilio.http.requests).toEqual([]);
    const joining = rig.join();
    await settle();

    expect(rig.twilio.http.requests).toHaveLength(1);
    const [request] = rig.twilio.http.calls('call.create');
    expect(request?.method).toBe('POST');
    const mount = `${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}`;
    const { Url, StatusCallback, ...rest } = { ...request?.data };
    expect(rest).toEqual({
      To: BRIDGE_NUMBER,
      From: OWN_NUMBER,
      Method: 'POST',
      Timeout: 30,
      // The longest meeting, the longest wait at the door, and a margin: the carrier never ends it first.
      TimeLimit: MAX_MINUTES * 60 + ADMIT_WAIT_SECONDS + 60,
      StatusCallbackMethod: 'POST',
      StatusCallbackEvent: ['completed'],
    });
    expect(String(Url)).toMatch(new RegExp(`^${mount}/meeting-voice\\?leg=[A-Za-z0-9_-]{16,}$`));
    expect(String(StatusCallback)).toMatch(new RegExp(`^${mount}/meeting-status\\?leg=[A-Za-z0-9_-]{16,}$`));
    // No other number anywhere in the request.
    const numbers = JSON.stringify(request).match(/\+\d{7,15}/g);
    expect([...new Set(numbers)].sort()).toEqual([OWN_NUMBER, BRIDGE_NUMBER].sort());

    // Answering, the wait at the door and the meeting place no further call.
    await rig.twilio.last().pickUp();
    await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    expect((await joining.done).state).toBe('joined');
    expect(rig.twilio.http.calls('call.create')).toHaveLength(1);

    // The receptionist is in this meeting already: a second way in is not opened.
    const again = await rig.join().done;
    expect(again).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(rig.twilio.http.calls('call.create')).toHaveLength(1);
    await rig.stop();
    expect(rig.twilio.hangUps()).toBe(1);
  });

  it('a meeting leg counts against no inbound call and lets the channel drain', async () => {
    const rig = dialRig();
    rig.join();
    await settle();
    expect(rig.channel.activeCalls()).toBe(1);
    await rig.channel.leave('meeting-0000-0001', 'drain');
    expect(rig.channel.activeCalls()).toBe(0);
    // Once the channel takes nothing new, it calls nobody.
    await rig.stop();
    expect(await rig.join().done).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(rig.twilio.http.calls('call.create')).toHaveLength(1);
  });
});
