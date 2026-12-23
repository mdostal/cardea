import { expect, it } from 'vitest';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

async function room(expectedGuests = 2, waitForPeople = true) {
  let guests = 0;
  const joiner = scriptedJoiner({ media: 'text' });
  const join = joiner.join;
  joiner.join = async (req) => {
    const result = await join(req);
    if (result.state === 'joined' && result.media.kind === 'text') result.media.guests = () => guests;
    return result;
  };
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], { expectedGuests, waitForPeople });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'welcome' }, target: LINK_TARGET });
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  const advance = async (ms: number) => {
    rig.clock.elapse(ms);
    await settle();
  };
  return {
    run,
    media,
    rig,
    advance,
    async count(n: number) {
      guests = n;
      media.signal(n ? 'participant_joined' : 'alone');
      await advance(1000);
    },
  };
}

it('waits silently, ignores pre-disclosure speech and starts only on a spoken request', async () => {
  const { run, media, rig, count, advance } = await room();
  await advance(60000);
  expect(media.spoken).toEqual([]);
  media.holdSpeech = true;
  await count(1);
  expect(media.spoken[0]).toMatch(/take notes.*one more person.*waiting/);
  media.hear('start now');
  media.holdSpeech = false;
  media.release();
  await settle();
  media.chat('start now');
  media.hear("Don't start now");
  await advance(20000);
  expect(media.spoken).toHaveLength(1);
  media.hear("Example Desk, let's get started.");
  await settle();
  expect(media.spoken[1]).toContain('How can I help?');
  expect(rig.fake.modelCalls()).toBe(0);
  media.hear('Could you help me schedule an appointment?');
  await settle();
  expect(rig.fake.modelCalls()).toBe(1);
  await run.leave('operator');
  expect(rig.clock.pending()).toBe(0);
});

it('starts when the last invitee arrives', async () => {
  const { run, media, count } = await room();
  await count(1);
  await count(2);
  expect(media.spoken.at(-1)).toContain('take notes');
  expect(media.spoken.at(-1)).toContain('How can I help?');
  await run.leave('operator');
});

it('starts after two minutes from the greeting', async () => {
  const { run, media, count, advance } = await room();
  await count(1);
  await advance(119999);
  expect(media.spoken).toHaveLength(1);
  await advance(1);
  expect(media.spoken[1]).toContain('How can I help?');
  await run.leave('operator');
});

it('cancels the wait on departure and leaves an empty room silently', async () => {
  const { run, media, count, advance, rig } = await room();
  await count(1);
  await count(0);
  await advance(121000);
  await run.leave('operator');
  expect(media.spoken).toHaveLength(1);
  expect(rig.clock.pending()).toBe(0);
});

it('opens immediately after greeting the only guest and supports opting out', async () => {
  const { run, media, count } = await room(1);
  await count(1);
  expect(media.spoken[0]).toContain('expecting anyone else');
  expect(media.spoken).toHaveLength(1);
  expect(media.spoken[0]).toContain('How can I help?');
  await run.leave('operator');
  const off = await room(2, false);
  expect(off.media.spoken[0]).toContain('How can I help?');
  await off.run.leave('operator');
});
