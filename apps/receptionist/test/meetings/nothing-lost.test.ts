// PANT-4247 (s42-nothing-lost): the words of a meeting are on disk while it runs. A service that is killed, or a
// connection that drops, leaves one meeting with one transcript and one set of notes, and the gap is marked. After
// "stop recording" nothing more is written, also after a restart. Scripted joiner, invented names, no network.
import { afterEach, describe, expect, it } from 'vitest';
import { writeWaitingNotes } from '../../src/core/call-notes.js';
import { deletePerson } from '../../src/data-handling/person.js';
import { fakeLlm, notesAnswer } from '../calls/support.js';
import { LINK } from '../operations/meetings-home.js';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { kill } from './kill.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

interface TurnRow {
  idx: number;
  role: string;
  text: string;
  speaker: string | null;
  at_ms: number;
}

/** A home whose assistant only takes notes, in a meeting of half an hour that began a minute ago. */
async function inMeeting(settings: Readonly<Record<string, string>> = {}): Promise<CalendarHome> {
  const home = await calendarHome();
  h = home;
  for (const [key, value] of Object.entries({ 'meetings.stance': 'notes', ...settings })) await home.set(key, value);
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
  return home;
}

/** Somebody says each line, a few seconds apart. */
async function say(home: CalendarHome, lines: readonly string[]): Promise<void> {
  for (const line of lines) {
    home.media().hear(line, 'Avery Example');
    home.clock.elapse(3_000);
    await home.quiet();
  }
}

const read = (home: CalendarHome) =>
  home.withStore(async (_meetings, store) => ({
    calls: await store.all<{ id: string; recording_state: string; leave_reason: string }>(
      'select id, recording_state, leave_reason from calls order by rowid',
    ),
    turns: await store.all<TurnRow>('select idx, role, text, speaker, at_ms from call_turns order by call_id, idx'),
    notes: await store.all<{ state: string }>('select state from call_notes'),
    gaps: await store.all<{ from_ms: number; to_ms: number | null; why: string }>(
      'select from_ms, to_ms, why from call_gaps order by idx',
    ),
    live: await store.all('select call_id from meeting_live'),
    lines: await store.all<{ text: string }>('select text from meeting_live_lines order by call_id, idx'),
    runs: await store.all('select meeting_id from meeting_runs'),
    events: await store.all<{ type: string; seq: number; untrusted_json: string | null }>(
      'select type, seq, untrusted_json from call_events order by seq',
    ),
  }));

/** The notes round of the running service, with a model that names what it was given. */
async function writeNotes(home: CalendarHome): Promise<{ summary: string; transcript: string } | undefined> {
  return home.withStore(async (_meetings, store) => {
    const model = fakeLlm(notesAnswer({ summary: 'The example plan was discussed.', topics: [], actions: [] }));
    await writeWaitingNotes(store, { model: async () => model, signal: new AbortController().signal });
    const row = await store.get<{ result: string | null }>('select result from call_notes');
    if (!row?.result) return undefined;
    return {
      summary: (JSON.parse(row.result) as { summary: string }).summary,
      transcript: JSON.stringify(model.requests),
    };
  });
}

const heard = (turns: readonly TurnRow[]) => turns.filter((turn) => turn.role === 'party').map((turn) => turn.text);
const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Point number ${from + i} of the example plan.`);

describe('a service that is killed in a meeting (PANT-4247)', () => {
  it('50 turns are on disk, and after the start they are the call and its notes are written', async () => {
    const home = await inMeeting({ 'meetings.rejoin_seconds': '0' });
    await say(home, numbered(1, 50));
    const running = await read(home);
    expect(running.calls).toEqual([]);
    expect(running.lines.filter(({ text }) => text.startsWith('Point number'))).toHaveLength(50);

    await kill(home);
    await home.open();
    const after = await read(home);
    expect(after.calls).toHaveLength(1);
    expect(heard(after.turns)).toEqual(numbered(1, 50));
    expect(after.turns.filter((turn) => turn.role === 'party').every((turn) => turn.speaker === 'Avery Example')).toBe(
      true,
    );
    // Each line keeps its time from the start of the meeting, and they rise.
    const times = after.turns.map((turn) => turn.at_ms);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect((times.at(-1) as number) - (times[1] as number)).toBeGreaterThanOrEqual(49 * 3_000);
    expect(after.live).toEqual([]);
    expect(after.gaps).toEqual([expect.objectContaining({ to_ms: null, why: 'restart' })]);
    expect(await home.states()).toEqual([['failed', 'lost']]);
    expect(home.link.joinCalls).toBe(1);

    const notes = await writeNotes(home);
    expect(notes?.transcript).toContain('Point number 50');
    expect(notes?.summary).toContain('did not get back in');
  });

  it('it goes back in, and it stays one meeting, one transcript and one set of notes with the gap marked', async () => {
    const home = await inMeeting();
    await say(home, numbered(1, 3));
    await kill(home);
    home.clock.elapse(2 * MINUTE);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    // The people there heard its opening: it says that it is back, who it is and what is kept.
    await expect
      .poll(() => home.media().spoken[0])
      .toMatch(/^I was cut off for a moment and am back\. .*I take notes\./);
    // Nothing is written of notes while the meeting goes on.
    expect(await writeNotes(home)).toBeUndefined();
    await say(home, numbered(4, 6));
    home.media().signal('ended');
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('ended');

    const after = await read(home);
    expect(after.calls).toHaveLength(1);
    expect(heard(after.turns)).toEqual(numbered(1, 6));
    expect(after.turns.map((turn) => turn.idx)).toEqual(after.turns.map((_, i) => i));
    expect(after.notes).toEqual([{ state: 'waiting' }]);
    expect(after.gaps).toHaveLength(1);
    const [gap] = after.gaps;
    expect(gap?.why).toBe('restart');
    expect((gap?.to_ms as number) - (gap?.from_ms as number)).toBeGreaterThanOrEqual(2 * MINUTE);
    const fourth = after.turns.find((turn) => turn.text.includes('number 4'));
    expect(fourth?.at_ms).toBeGreaterThanOrEqual(gap?.to_ms as number);
    expect([after.live, after.runs]).toEqual([[], []]);
    const notes = await writeNotes(home);
    expect(notes?.summary).toContain('Cardea was out of the meeting');
    expect(notes?.transcript).toContain('Point number 1');
    expect(notes?.transcript).toContain('Point number 6');
  });

  it('killed again and again it is still one call, and it is left alone after three times', async () => {
    const home = await inMeeting();
    for (let time = 1; time <= 4; time += 1) {
      await say(home, [`Round ${time} of the example plan.`]);
      await kill(home);
      await home.open();
      if (time < 4) await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    }
    const after = await read(home);
    expect(home.link.joinCalls).toBe(4);
    expect(await home.states()).toEqual([['failed', 'lost']]);
    expect(after.calls).toHaveLength(1);
    expect(heard(after.turns)).toEqual([1, 2, 3, 4].map((time) => `Round ${time} of the example plan.`));
    expect(after.gaps.map(({ to_ms }) => to_ms === null)).toEqual([false, false, false, true]);
  });

  it('it does not go back in once the planned time is over', async () => {
    const late = await inMeeting();
    await say(late, ['See you all next week.']);
    await kill(late);
    late.clock.elapse(40 * MINUTE);
    await late.open();
    await late.quiet();
    expect(late.link.joinCalls).toBe(1);
    expect(heard((await read(late)).turns)).toEqual(['See you all next week.']);
  });

  it('it does not go back in when somebody was taking it out', async () => {
    const ended = await inMeeting();
    await say(ended, ['One moment.']);
    await ended.withStore((_meetings, store) => store.run("update meeting_runs set leaving = 'operator'"));
    await kill(ended);
    await ended.open();
    await ended.quiet();
    expect(ended.link.joinCalls).toBe(1);
    expect((await ended.states())[0]).toEqual(['failed', 'lost']);
  });

  it('the operator taking it out is on disk before it has left', async () => {
    const home = await inMeeting();
    let seen: unknown;
    const { leave } = home.link;
    home.link.leave = async (id, reason) => {
      seen = await home.withStore((_meetings, store) => store.get('select leaving from meeting_runs'));
      return leave.call(home.link, id, reason);
    };
    const [meeting] = await home.withStore((meetings) => meetings.list(1));
    await home.must(['meetings', 'leave', SLUG, meeting?.id as string]);
    expect(seen).toEqual({ leaving: 'operator' });
  });
});

describe('a connection that drops (PANT-4247)', () => {
  it('in again: one meeting, one transcript, one set of notes, and the gap between them', async () => {
    const home = await inMeeting();
    await say(home, numbered(1, 2));
    home.link.script({ state: 'hold' });
    home.media().signal('lost');
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await home.quiet();
    home.clock.elapse(20_000);
    home.link.admit();
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    expect(await writeNotes(home)).toBeUndefined();
    await say(home, numbered(3, 4));
    home.media().signal('ended');
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('ended');

    const after = await read(home);
    expect(after.calls).toHaveLength(1);
    expect(heard(after.turns)).toEqual(numbered(1, 4));
    expect(after.gaps).toEqual([expect.objectContaining({ why: 'connection', to_ms: expect.any(Number) })]);
    expect(after.notes).toEqual([{ state: 'waiting' }]);
    // The events of both parts are in the one call, one after the other.
    expect(after.events.filter(({ type }) => type === 'session.started')).toHaveLength(2);
    // What the live view calls the second part leads to the same call.
    const part = await home.withStore((_meetings, store) =>
      store.get<{ session_id: string }>('select session_id from call_parts'),
    );
    const shown = await home.api('calls.show', { slug: SLUG, id: part?.session_id });
    expect(shown.body.data.call.id).toBe(after.calls[0]?.id);
    expect(shown.body.data.call.gaps).toEqual([
      { from_ms: after.gaps[0]?.from_ms, to_ms: after.gaps[0]?.to_ms, why: 'connection' },
    ]);
    expect((await writeNotes(home))?.summary).toMatch(/Cardea was out of the meeting in minute \d/);
  });
});

describe('a meeting joined by hand (PANT-4249)', () => {
  it('only taking notes, it goes back in after more than the hour nobody chose', async () => {
    const home = await calendarHome();
    h = home;
    await home.set('meetings.stance', 'notes');
    const service = await home.open();
    await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    const talk = async (minutes: number) => {
      for (let i = 0; i < minutes / 4; i += 1) {
        home.media().hear(`Point number ${i} of the example plan.`, 'Avery Example');
        await home.pass(4 * MINUTE);
      }
    };
    await talk(68);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
    await kill(home);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await talk(20);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
  });
});

describe('"stop recording" holds for the meeting (PANT-4247)', () => {
  const SECRET = 'The example budget is forty.';

  it('nothing after it is written while the meeting runs, nor when the connection drops and it is in again', async () => {
    const home = await inMeeting();
    await say(home, ['Good morning.', 'Please stop recording.', SECRET]);
    const running = await read(home);
    expect(running.lines.map(({ text }) => text)).toContain('Please stop recording.');
    expect(JSON.stringify(running)).not.toContain(SECRET);

    home.media().signal('lost');
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await say(home, [SECRET]);
    expect(JSON.stringify(await read(home))).not.toContain(SECRET);
    home.media().signal('ended');
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('ended');
    const after = await read(home);
    expect(after.calls).toEqual([expect.objectContaining({ recording_state: 'stopped' })]);
    expect(heard(after.turns)).toEqual(['Good morning.', 'Please stop recording.']);
    expect(JSON.stringify(after)).not.toContain(SECRET);
  });

  it('after a kill it stays stopped, and it does not go back in', async () => {
    const home = await inMeeting();
    await say(home, ['Good morning.', 'Please stop recording.', SECRET]);
    await kill(home);
    await home.open();
    await home.quiet();
    const after = await read(home);
    expect(home.link.joinCalls).toBe(1);
    expect(after.calls).toEqual([expect.objectContaining({ recording_state: 'stopped' })]);
    expect(heard(after.turns)).toEqual(['Good morning.', 'Please stop recording.']);
    expect(JSON.stringify(after)).not.toContain(SECRET);
  });

  it('a part that began after it had stopped, cut off before a word, is not a recorded one', async () => {
    const home = await inMeeting();
    await say(home, ['Good morning.']);
    await home.withStore(async (_meetings, store) => {
      await store.run("update meeting_runs set silenced = 'operator'");
      await store.run("delete from meeting_live_lines where role = 'party'");
    });
    await kill(home);
    await home.open();
    await home.quiet();
    expect((await read(home)).calls).toEqual([expect.objectContaining({ recording_state: 'stopped' })]);
  });

  it('killed between hearing it and writing that it stopped, it still counts', async () => {
    const home = await inMeeting();
    await say(home, ['Good morning.', 'Please stop recording.']);
    await home.withStore(async (_meetings, store) => {
      await store.run('update meeting_live set stopped_at_turn = null');
      await store.run('update meeting_runs set silenced = null');
    });
    await kill(home);
    await home.open();
    await home.quiet();
    expect(home.link.joinCalls).toBe(1);
    expect((await read(home)).calls).toEqual([expect.objectContaining({ recording_state: 'stopped' })]);
  });
});

describe('erasing a person (PANT-4247)', () => {
  it('takes the words of a meeting that is still running too', async () => {
    const home = await inMeeting();
    await say(home, ['Good morning.']);
    await home.withStore(async (_meetings, store) => {
      const row = await store.get<{ contact_id: string }>('select contact_id from meeting_live');
      const found = { contactIds: [row?.contact_id as string], nodeIds: [], localNodeIds: [], organisers: [] };
      await store.transaction((tx) => deletePerson(tx, 'salt-for-the-test', found, async () => undefined));
    });
    const left = await read(home);
    expect([left.live, left.lines]).toEqual([[], []]);
  });
});
