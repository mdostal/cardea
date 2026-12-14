// C4.94: one receptionist with its phone number, Slack, Telegram, Discord and the agent channel, all at
// once, from the setup to the records (channels plan, the epic's done-when). The steps and what each must
// show are in `channels-run.ts`.
import { afterEach, describe, expect, it } from 'vitest';
import { A2A, type ChannelsInstall, channelsInstall, DISCORD, PHONE, SLACK, TELEGRAM } from './channels-rig.js';
import { acceptanceRun } from './channels-run.js';

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

describe('the channels epic on one install (C4.94)', () => {
  it('five channels, one receptionist', async () => {
    c = await channelsInstall();
    await acceptanceRun(c);

    // Three conversations are still open. Stopping the service finishes each, and none is lost.
    expect(await c.live()).toHaveLength(3);
    const begun = c.events.filter((e) => e.type === 'session.started');
    await c.h.started[0]?.close();
    const ended = c.events.filter((e) => e.type === 'session.ended').map((e) => e.sessionId);
    expect([...ended].sort()).toEqual(begun.map((e) => e.sessionId).sort());

    const run = await c.must(['calls', 'list', 'studio', '--json']);
    const { calls } = JSON.parse(run.out) as { calls: { id: string; channel_id: string; path: string | null }[] };
    expect(calls).toHaveLength(begun.length);
    const count = (id: string) => calls.filter((call) => call.channel_id === id).length;
    expect(Object.fromEntries([PHONE, SLACK, TELEGRAM, DISCORD, A2A].map((id) => [id, count(id)]))).toEqual({
      [PHONE]: 2,
      [SLACK]: 2,
      [TELEGRAM]: 1,
      [DISCORD]: 2,
      [A2A]: 1,
    });
    expect(c.h.outbound).toEqual([]);
  });
});
