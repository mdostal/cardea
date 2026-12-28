// s18-speak-up, S18.50, S18.52, S18.53, S18.55 (proposed D127): a line the outside step wrote reaches the room only
// when the role and the meeting allow it, in a pause, within limits, and in ask mode only after the operator's yes.
// Stand-ins for the outside step and the room; invented lines only.
import { describe, expect, it } from 'vitest';
import { NoticeAnswerSchema } from '../../src/meetings/companion/notice.js';
import type { OutsideRun, RoomCandidate } from '../../src/meetings/companion/outside.js';
import {
  createSpeakUp,
  ROOM_LINE_ASK_MS,
  type RoomLineEvent,
  type RoomLineMode,
  type RoomLineVia,
} from '../../src/meetings/companion/speak-up.js';
import { COMPANION_ROOM, roomOutputOf } from '../../src/meetings/companion/store.js';
import { PointsAnswerSchema } from '../../src/screen/points.js';
import { meetingClock, settle } from '../meetings/rig.js';
import { LINK, meetingsHome, OTHER_SLUG, person } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';
import { contextText, fakeModel } from './rig.js';

const LINE = 'Earlier you said you would come back to pricing; is now a good time?';
const OTHER = 'The workshop on the ninth still has two seats.';
const SECOND = 6 * 1000;

function rig(
  opts: {
    mode?: RoomLineMode;
    via?: RoomLineVia;
    lines?: number;
    runs?: (OutsideRun | Promise<OutsideRun>)[];
    timers?: (clock: ReturnType<typeof meetingClock>) => ReturnType<typeof meetingClock>;
  } = {},
) {
  const clock = meetingClock();
  const runs = [...(opts.runs ?? [])];
  const delivered: { text: string; via: RoomLineVia }[] = [];
  const events: RoomLineEvent[] = [];
  let asked = 0;
  let id = 0;
  const speakUp = createSpeakUp({
    mode: opts.mode ?? 'ask',
    via: opts.via ?? 'voice',
    limits: { linesPerCall: opts.lines ?? 2, gapMs: 5 * 60_000, pauseMs: 2000 },
    timers: opts.timers?.(clock) ?? clock,
    name: 'Example Desk',
    outside: {
      async run() {
        asked += 1;
        return runs.shift() ?? { status: 'nothing' };
      },
    },
    async deliver(text, via) {
      delivered.push({ text, via });
      return true;
    },
    record: (event) => void events.push(event),
    newId: () => `line-${++id}`,
  });
  const elapse = async (ms: number) => {
    clock.elapse(ms);
    await settle(5);
  };
  return { clock, speakUp, delivered, events, elapse, asked: () => asked };
}

const said = (text: string, by: RoomCandidate['by'] = 'room'): OutsideRun => ({
  status: 'candidates',
  candidates: [{ text, reason: 'promise', by }],
});

describe('S18.50 room voice off: nothing is said or posted', () => {
  it('off, or a private meeting, gives no way into the room at all', () => {
    for (const room of COMPANION_ROOM) expect(roomOutputOf('off', room)).toBeUndefined();
    for (const voice of ['ask', 'auto'] as const) expect(roomOutputOf(voice, 'private')).toBeUndefined();
    expect(roomOutputOf('ask', 'voice')).toEqual({ mode: 'ask', via: 'voice' });
    expect(roomOutputOf('auto', 'chat')).toEqual({ mode: 'auto', via: 'chat' });
  });
});

describe('S18.52 ask mode and a yes while a guest still speaks: said once, in the pause', () => {
  it('waits for the pause, says the line once, and never again', async () => {
    const h = rig({ runs: [said(LINE)] });
    h.speakUp.heard({ text: 'We will come back to pricing later.' });
    await h.elapse(2 * 1000);
    expect(h.events).toEqual([
      { state: 'pending', lineId: 'line-1', text: LINE, by: 'room', until: h.clock.now() + ROOM_LINE_ASK_MS },
    ]);
    expect(h.delivered).toEqual([]);

    // A guest starts again; the yes comes while they are mid-sentence and shown speaking.
    h.speakUp.speaking(true);
    h.speakUp.heard({ text: 'So what I wanted to say is, and' });
    expect(h.speakUp.approve('line-1')).toBe(true);
    await h.elapse(5 * SECOND);
    expect(h.delivered).toEqual([]);
    h.speakUp.speaking(false);
    await h.elapse(5 * SECOND);
    expect(h.delivered).toEqual([]);
    // The sentence ends; after the set silence the line is said, once.
    h.speakUp.heard({ text: 'we should look at the numbers first, I think.' });
    await h.elapse(1000);
    expect(h.delivered).toEqual([]);
    await h.elapse(1000);
    expect(h.delivered).toEqual([{ text: LINE, via: 'voice' }]);
    expect(h.events.map((event) => event.state)).toEqual(['pending', 'approved', 'said']);
    expect(h.speakUp.approve('line-1')).toBe(false);
    await h.elapse(60 * SECOND);
    expect(h.delivered).toHaveLength(1);
  });

  it('the operator speaking is a voice it never talks over', async () => {
    const h = rig({ mode: 'auto', runs: [said(LINE)] });
    h.speakUp.speaking(true);
    h.speakUp.heard({ text: 'Let me just add one thing about the timeline.' });
    await h.elapse(10 * SECOND);
    expect(h.asked()).toBe(0);
    h.speakUp.speaking(false);
    await h.elapse(2 * 1000);
    expect(h.delivered).toEqual([{ text: LINE, via: 'voice' }]);
  });
});

describe('S18.53 ask mode with no answer in 60 seconds: nothing is said', () => {
  it('drops the line when the minute is over, and a late yes changes nothing', async () => {
    const h = rig({ runs: [said(LINE)] });
    h.speakUp.heard({ text: 'Any other questions?' });
    await h.elapse(2 * 1000);
    await h.elapse(ROOM_LINE_ASK_MS);
    expect(h.events.at(-1)).toEqual({ state: 'dropped', lineId: 'line-1', reason: 'expired', by: 'room' });
    expect(h.speakUp.approve('line-1')).toBe(false);
    await h.elapse(10 * 60_000);
    expect(h.delivered).toEqual([]);
  });

  it('stay quiet drops what waits and stops it for good', async () => {
    const h = rig({ runs: [said(LINE), said(OTHER)] });
    h.speakUp.heard({ text: 'Any other questions?' });
    await h.elapse(2 * 1000);
    h.speakUp.stop();
    expect(h.speakUp.approve('line-1')).toBe(false);
    expect(h.events.at(-1)).toMatchObject({ state: 'dropped', reason: 'quiet' });
    h.speakUp.heard({ text: 'Anything else?' });
    await h.elapse(10 * 60_000);
    expect(h.delivered).toEqual([]);
    expect(h.asked()).toBe(1);
  });
});

describe('S18.55 once the limit is reached, further candidates are dropped and recorded', () => {
  it('says the first line, drops the rest by limit, gap or repeat, and stops asking', async () => {
    const h = rig({
      mode: 'auto',
      via: 'chat',
      lines: 1,
      runs: [
        {
          status: 'candidates',
          candidates: [
            { text: LINE, reason: 'promise', by: 'room' },
            { text: OTHER, reason: 'fact', by: 'room' },
          ],
        },
      ],
    });
    h.speakUp.heard({ text: 'Any other questions?' });
    await h.elapse(2 * 1000);
    expect(h.delivered).toEqual([{ text: LINE, via: 'chat' }]);
    expect(h.events).toEqual([
      { state: 'dropped', lineId: 'line-2', reason: 'limit', by: 'room' },
      { state: 'posted', lineId: 'line-1', text: LINE, by: 'room' },
    ]);
    h.speakUp.heard({ text: 'Okay, next item.' });
    await h.elapse(30 * 60_000);
    expect(h.asked()).toBe(1);
    expect(h.speakUp.lines()).toBe(1);
  });

  it('within the gap the outside step is not asked; a line already said is never said again', async () => {
    const h = rig({ mode: 'auto', runs: [said(LINE), said(LINE), said(OTHER)] });
    h.speakUp.said(OTHER);
    h.speakUp.heard({ text: 'Any other questions?' });
    await h.elapse(2 * 1000);
    expect(h.delivered).toHaveLength(1);
    h.speakUp.heard({ text: 'Next item then.' });
    await h.elapse(60 * SECOND);
    expect(h.asked()).toBe(1);
    await h.elapse(5 * 60_000);
    h.speakUp.heard({ text: 'Anything else?' });
    await h.elapse(2 * 1000);
    h.speakUp.heard({ text: 'Anything at all?' });
    await h.elapse(2 * 1000);
    expect(h.delivered).toEqual([{ text: LINE, via: 'voice' }]);
    expect(
      h.events.filter((event) => event.state === 'dropped').map((event) => event.state === 'dropped' && event.reason),
    ).toEqual(['repeat', 'repeat']);
  });
});

describe('a pause is never lost (PANT-3731)', () => {
  it('a pause that comes while the outside step is still at work is taken up when that ends', async () => {
    let finish: (run: OutsideRun) => void = () => {};
    const slow = new Promise<OutsideRun>((resolve) => {
      finish = resolve;
    });
    const h = rig({ mode: 'auto', runs: [slow, said(LINE, 'operator')] });
    h.speakUp.heard({ text: 'That settles the workshop dates.' });
    await h.elapse(2000);
    expect(h.asked()).toBe(1);
    h.speakUp.heard({ text: 'We can move to the next item.' });
    await h.elapse(2000);
    expect(h.asked()).toBe(1);
    finish({ status: 'nothing' });
    await h.elapse(0);
    await h.elapse(0);
    // Nobody spoke again, and the second pause still had its turn.
    expect(h.asked()).toBe(2);
    expect(h.delivered).toEqual([{ text: LINE, via: 'voice' }]);
    await h.elapse(60 * SECOND);
    expect(h.asked()).toBe(2);
  });

  it('a timer that fires a moment early waits for the rest of the pause', async () => {
    let early = true;
    const h = rig({
      timers: (clock) => ({
        ...clock,
        setTimeout: (run: () => void, ms: number) => {
          const at = early ? ms - 1 : ms;
          early = false;
          return clock.setTimeout(run, at);
        },
      }),
    });
    h.speakUp.heard({ text: 'We can move to the next item.' });
    await h.elapse(1999);
    expect(h.asked()).toBe(0);
    await h.elapse(1);
    expect(h.asked()).toBe(1);
  });
});

it('refuses and audits an ask that copies a private note in the running meeting service', async () => {
  const home = await meetingsHome();
  try {
    await home.addJoiner();
    await home.must(['assistants', 'set', 'bo', '--name', 'Bo'], person);
    await home.must(['roles', 'assign', OTHER_SLUG, '--audience', 'inside', '--default', 'bo'], person);
    await home.must(['settings', 'set', SLUG, 'meetings.companion.room_voice', 'auto'], person);
    const service = await home.start();
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
    const meeting = { slug: SLUG, id: joined.body.data.id as string };
    await expect.poll(() => home.states()).toEqual([['in_meeting', null]]);
    const media = home.link.media[0] as ScriptedTextMedia;
    const on = await service.confirmed('meetings.companion', { ...meeting, companion: 'on' });
    expect(on.body.data, JSON.stringify(on.body)).toMatchObject({ companion: 'on', room: 'voice' });
    const handover = await service.call('meetings.leave', { ...meeting, handed_over: true });
    expect(handover.body.data.state).toBe('in_meeting');
    const spoken = media.spoken.length;

    const privateText = 'The backup supplier requires a copper deposit';
    const model = fakeModel(() => ({ notes: [{ kind: 'forgot', text: privateText, sources: ['t1'] }] }));
    home.script(model);
    media.hear('That settles the workshop dates.', 'Guest One');
    // The call screen's points step (s24-points) reads the same lines with its own schema; only the notes count here.
    const notes = () => model.calls.filter((call) => call.schema === NoticeAnswerSchema);
    await expect.poll(() => notes().length, { timeout: 8000 }).toBe(1);
    expect(notes().map(contextText)[0]).toContain('[t1] That settles the workshop dates.');

    const refused = async () => (await home.audit()).filter((row) => row.reason === 'companion_wall_refused');
    expect(await refused()).toEqual([]);
    const ask = await service.confirmed('meetings.companion.reply.ask', { ...meeting, topic: privateText });
    expect(ask.status, JSON.stringify(ask.body)).toBe(200);
    media.hear('We can move to the next item.', 'Guest One');
    await expect.poll(refused, { timeout: 8000 }).toMatchObject([{ subject_id: meeting.id, actor: 'system' }]);
    // The inside step may recall its note. The wall must stop the outside request before generation.
    for (const call of model.calls) expect([NoticeAnswerSchema, PointsAnswerSchema]).toContain(call.schema);
    expect(media.spoken.slice(spoken)).toEqual([]);
    expect((await service.call('calls.list', { slug: SLUG })).body.data.calls).toHaveLength(0);
    await service.confirmed('meetings.companion.reply', { ...meeting, reply: 'read' });
    await service.call('meetings.leave', meeting);
    const calls = (await service.call('calls.list', { slug: SLUG })).body.data.calls;
    expect(calls).toHaveLength(1);
    const shown = await service.call('calls.show', { slug: SLUG, id: calls[0].id });
    expect(shown.body.data.call.companion).toContainEqual(expect.objectContaining({ reply: 'read', note_id: 'n1' }));
    expect(JSON.stringify(shown.body.untrusted)).toContain(privateText);
    expect(JSON.stringify(shown.body.data)).not.toContain(privateText);
  } finally {
    await home.close();
  }
}, 180_000);

it('a declined proposal is dropped once and cannot be approved later', async () => {
  const h = rig({ runs: [said(LINE)] });
  h.speakUp.heard({ text: 'Can we return to pricing?' });
  await h.elapse(2000);
  expect(h.speakUp.decline()).toBe(true);
  expect(h.speakUp.approve('line-1')).toBe(false);
  await h.elapse(ROOM_LINE_ASK_MS);
  expect(h.events.map((e) => e.state)).toEqual(['pending', 'dropped']);
  expect(h.events[1]).toMatchObject({ reason: 'declined' });
  expect(h.delivered).toEqual([]);
});
