// C4.25: one notice per taken message to each running operator-only channel with `notify`; none to a
// channel that answers guests, and no caller text while `notices.include_summary` is off (channels plan
// 4.3). The notice holds the outcome kind, the time, the channel and a link to the operator UI.
import { afterEach, describe, expect, it } from 'vitest';
import { onceStored } from '../../src/channels/notices.js';
import { channelsHome } from './harness.js';
import { CALLER_TEXT, noticesOver } from './notices-support.js';

const OPS_A = 'channel.test-ops-a';
const OPS_B = 'channel.test-ops-b';
const GUESTS = 'channel.test-guests';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe('C4.25 notices', () => {
  it('one notice per operator channel, no caller text', async () => {
    const h = await channelsHome([{ id: OPS_A }, { id: OPS_B }, { id: GUESTS }]);
    const n = noticesOver(h);
    close = async () => {
      n.dispatcher.close();
      await h.close();
    };
    for (const id of [OPS_A, OPS_B, GUESTS]) {
      expect((await h.run(['channels', 'connect', 'studio', id], h.person)).code).toBe(0);
    }
    expect((await h.run(['channels', 'audience', 'studio', GUESTS, 'guests'], h.person)).code).toBe(0);
    await h.connected.sync();
    expect(h.probes.get(GUESTS)?.audience?.()).toBe('guests');

    const ended = n.messageTaken();
    await n.dispatcher.settled();

    for (const id of [OPS_A, OPS_B]) {
      const notices = h.probes.get(id)?.notices ?? [];
      expect(notices, id).toHaveLength(1);
      expect(notices[0]?.scopeId).toBe('studio');
      expect(notices[0]?.text).toBe(`A message was taken on phone at ${ended.at}.\nhttp://127.0.0.1:4100/ui/messages`);
      expect(notices[0]?.text).not.toContain(CALLER_TEXT);
    }
    expect(h.probes.get(GUESTS)?.notices).toEqual([]);
    // With the summary off the stored message is never read.
    expect(n.summaryReads).toEqual([]);
    expect(n.warnings).toEqual([]);

    // A conversation that ends without a message and needs nothing sends nothing.
    n.bus.publish({
      scopeId: 'studio',
      sessionId: 'call-0002',
      channel: { id: 'phone', kind: 'live' },
      type: 'session.ended',
      data: { outcome: 'ended', why: 'caller_hung_up', endedBy: 'caller_hung_up', durationMs: 3_000, turns: 1 },
    });
    await n.dispatcher.settled();
    expect(h.probes.get(OPS_A)?.notices).toHaveLength(1);
  });

  it('says that nobody took a put-through, with who and what about only when summaries are on (PANT-4292)', async () => {
    const h = await channelsHome([{ id: OPS_A }]);
    const n = noticesOver(h);
    close = async () => {
      n.dispatcher.close();
      await h.close();
    };
    expect((await h.run(['channels', 'connect', 'studio', OPS_A], h.person)).code).toBe(0);
    await h.connected.sync();
    const ended = n.notTaken();
    await n.dispatcher.settled();
    const line = `Nobody took a call that was put through, and no message was left on channel.phone-example at ${ended.at}.`;
    expect(h.probes.get(OPS_A)?.notices[0]?.text).toBe(`${line}\nhttp://127.0.0.1:4100/ui/calls/call-0003`);
    expect(n.summaryReads).toEqual([]);

    expect((await h.run(['settings', 'set', 'studio', 'notices.include_summary', 'true'], h.person)).code).toBe(0);
    n.notTaken('call-0004');
    await n.dispatcher.settled();
    expect(h.probes.get(OPS_A)?.notices[1]?.text).toContain(`Summary: ${CALLER_TEXT}`);
    expect(n.summaryReads).toEqual(['call-0004']);
  });

  it('waits for a call record that is written just after the end', async () => {
    let reads = 0;
    expect(await onceStored(async () => (++reads < 3 ? undefined : 'there'), { everyMs: 1 })).toBe('there');
    expect(await onceStored(async () => undefined, { tries: 2, everyMs: 1 })).toBeUndefined();
  });
});
