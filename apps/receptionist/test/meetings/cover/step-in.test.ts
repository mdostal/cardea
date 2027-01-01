// s19 (cover for me), s19-step-in: once it stands in, it hosts as the role, with fakes only.
// - S19.30: only the assistant and a recorder bot at N → it does not start; a person joins → it asks first.
// - S19.31: two guests silent from 10:00 to 10:05 → the quiet rule does not send it away; it steps in at 10:05.
// - S19.32: it steps in → the opening, with no reason and no promise, then the unchanged recording notice.
// - S19.33: a third guest joins a meeting somebody else organises while it covers → it stays host.
// - S19.34: asked to agree a price → it does not, says it waits for the operator, notes it, calls no tool.
// - S19.36: "please stop hosting" → one acknowledgement, then notes only for the rest of the meeting.
// Placeholder names only.
import type { ExchangedLine } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createMeetingBehaviour } from '../../../src/meetings/behaviour/behaviour.js';
import { SILENT_MS } from '../../../src/meetings/behaviour/leave-rules.js';
import { type Kept, meetingNotYoursLine, meetingRecordingNotice } from '../../../src/meetings/behaviour/lines.js';
import type { StanceSetting } from '../../../src/meetings/behaviour/stance.js';
import { type CoverAsk, type CoverDecision, createCoverAsk } from '../../../src/meetings/cover/ask.js';
import { attachCoverAsk } from '../../../src/meetings/cover/live.js';
import {
  asksToCommit,
  asksToStopHosting,
  COVER_STOP_LINE,
  coverOpeningLine,
  coverWaitsLine,
} from '../../../src/meetings/cover/step-in.js';
import { startTextSession } from '../../../src/meetings/text-session.js';
import { createScriptedConversation } from '../../support/scripted-conversation.js';
import { type ScriptedTextMedia, scriptedJoiner, scriptedTextMedia } from '../../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingClock, meetingRig, settle } from '../rig.js';
import { MINUTE } from '../store-rig.js';

const RECEPTIONIST = 'Robin';
const OPERATOR = 'Sam';
const KEPT: Kept = { notes: true, audio: false };
const OPENING = coverOpeningLine(RECEPTIONIST, OPERATOR);
const REPLY = 'The agenda has three items.';

/** A meeting it joined to cover for Sam: the behaviour around a scripted conversation, on a text session. */
async function covering(opts: { stance?: StanceSetting; organises?: boolean } = {}) {
  const clock = meetingClock();
  const media: ScriptedTextMedia = scriptedTextMedia();
  let stops = 0;
  const behaviour = createMeetingBehaviour({
    clock,
    names: { receptionistName: RECEPTIONIST, answersFor: 'Example Studio' },
    // While it waits for the operator it only takes notes, as cover for me joins (s19-operator-presence).
    listen: 'addressed',
    stance: opts.stance ?? 'meeting',
    organises: opts.organises ?? false,
    kept: () => KEPT,
    operator: { roster() {}, who: (label) => (label === OPERATOR ? 'confirmed' : 'other') },
    cover: {
      spokenName: OPERATOR,
      stopped: () => {
        stops += 1;
      },
    },
  });
  const tools: string[] = [];
  const scripted = createScriptedConversation(() => ({ say: REPLY }), 'cover');
  const noted: { party?: string; said?: string }[] = [];
  const told: string[] = [];
  const inner = {
    ...scripted,
    noteExchange(exchange: ExchangedLine) {
      noted.push({
        ...('party' in exchange
          ? { party: exchange.party.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ') }
          : {}),
        ...('said' in exchange ? { said: exchange.said } : {}),
      });
      return undefined;
    },
    noteForModel(text: string) {
      told.push(text);
    },
  };
  const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
  const conversation = await behaviour
    .wrap({ begin: async () => inner })
    .begin({ channelSessionRef: 'fixture', contact });
  const session = startTextSession({
    media,
    conversation,
    contact,
    timers: clock,
    mayInterrupt: behaviour.mayInterrupt,
    hearCommand: behaviour.hearCommand,
    answerRight: behaviour.answerRight,
  });
  await session.announced;
  return {
    clock,
    media,
    behaviour,
    scripted,
    noted,
    told,
    tools,
    stops: () => stops,
    session,
    /** It stands in: the lines it says, as the live meeting says them. */
    async stepIn() {
      const lines = behaviour.stepIn();
      for (const line of lines) await session.output.speak('fixture', line);
      await settle();
      return lines;
    },
    async hear(text: string, speaker = 'Guest'): Promise<string[]> {
      const before = media.spoken.length;
      media.hear(text, speaker);
      await settle();
      return media.spoken.slice(before);
    },
  };
}

function ask(startsAt: number, clock: ReturnType<typeof meetingClock>) {
  const seen: CoverDecision[] = [];
  const cover = createCoverAsk({ clock, startsAt, afterMinutes: 5, on: (d) => seen.push(d) });
  return { cover, seen };
}

describe('s19-step-in: it hosts as the role', () => {
  it('S19.30: with only the assistant and a recorder bot at N it does not start; a person joins and it asks first', () => {
    const clock = meetingClock();
    const startsAt = clock.now();
    const { cover, seen } = ask(startsAt, clock);
    // The joiner counts a known recorder bot out: nobody besides the assistant is waiting.
    cover.people(0);
    clock.elapse(10 * MINUTE);
    expect(seen).toEqual([]);
    expect(cover.status().phase).toBe('waiting');
    // An unknown bot counts as a person (the joiner cannot tell it from one): it asks first, it does not start.
    cover.people(1);
    expect(seen.map((d) => d.type)).toEqual(['asked']);
    expect(cover.status().phase).toBe('asked');
    clock.elapse(2 * MINUTE);
    expect(seen.map((d) => d.type)).toEqual(['asked', 'started']);
  });

  it('S19.31: two silent guests from 10:00 to 10:05 do not send it away by the quiet rule; it steps in at 10:05', async () => {
    const quietFor = async (hold: boolean) => {
      const joiner = scriptedJoiner();
      let cover: CoverAsk | undefined;
      const rig = meetingRig(
        [{ id: joiner.id, joiner }],
        hold
          ? {
              holdsQuiet: () => {
                const now = cover?.status();
                return now !== undefined && (now.phase === 'waiting' || now.phase === 'asked') && now.waiting > 0;
              },
            }
          : {},
      );
      const started = ask(rig.clock.now(), rig.clock);
      cover = started.cover;
      const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'event-0001' }, target: LINK_TARGET });
      await settle();
      let left: string | undefined;
      void run.done.then((result) => {
        left = result.reason;
      });
      // Two guests, and nobody says a word.
      cover.people(2);
      for (let s = 0; s < SILENT_MS / 1000 + 1; s += 1) {
        rig.clock.elapse(1000);
        await settle(2);
      }
      const result = { left, decisions: started.seen.map((d) => d.type) };
      await run.leave('operator');
      return result;
    };
    // The leave rule as it was: five quiet minutes send it away before it could step in.
    expect((await quietFor(false)).left).toBe('silent');
    // People wait for the operator: the quiet is held, and it steps in at N.
    const held = await quietFor(true);
    expect(held.left).toBeUndefined();
    expect(held.decisions).toEqual(['asked', 'started']);
  });

  it('S19.32: the first line once it steps in is the opening, then the unchanged recording notice', async () => {
    const room = await covering();
    const before = room.media.spoken.length;
    const lines = await room.stepIn();
    expect(lines).toEqual([OPENING, meetingRecordingNotice(KEPT)]);
    expect(room.media.spoken.slice(before)).toEqual(lines);
    expect(OPENING).toBe("Hi, I'm Robin, Sam's assistant. Sam is running late, so we can go ahead and get started.");
    // No reason for the lateness, and no promise that the operator comes.
    expect(OPENING).not.toMatch(/\b(?:because|traffic|stuck|will be here|soon|minutes|promise)\b/i);
    // It steps in once.
    expect(room.behaviour.stepIn()).toEqual([]);
  });

  it('told to only listen it does not step in, and does not carry on after a hand-back (PANT-4301)', async () => {
    const room = await covering();
    room.behaviour.choose({ stance: 'notes', answersToName: true });
    expect(room.behaviour.stepIn()).toEqual([]);
    expect(room.behaviour.stance()).toBe('notes');

    const back = await covering();
    await back.stepIn();
    back.behaviour.handBack();
    back.behaviour.handedBackSaid();
    back.behaviour.choose({ stance: 'notes', answersToName: true });
    expect(back.behaviour.carryOn()).toBe(false);
    expect(back.behaviour.covering()).toBe(false);
  });

  it('S19.33: a third guest in a meeting somebody else organises keeps it host while it covers', async () => {
    for (const stance of ['meeting', 'auto'] as const) {
      const room = await covering({ stance, organises: false });
      room.behaviour.people(2);
      await room.stepIn();
      expect(room.behaviour.stance()).toBe('host');
      room.behaviour.people(3);
      expect(room.behaviour.stance()).toBe('host');
      // Addressed-only is lifted: a question to the room, without its name, is answered as the host.
      expect(await room.hear('What is on the agenda today?')).toEqual([REPLY]);
    }
  });

  it('S19.34: asked to agree a price it does not agree, says it waits for the operator and notes it', async () => {
    const room = await covering();
    await room.stepIn();
    const calls = room.scripted.modelCalls.length;
    const asked = 'Can you agree a price of two thousand dollars for the project today?';
    expect(await room.hear(asked)).toEqual([coverWaitsLine(OPERATOR)]);
    // Code answers it: the model is not asked, so no tool is called at all.
    expect(room.scripted.modelCalls.length).toBe(calls);
    expect(room.noted).toContainEqual({ party: asked });
    expect(room.noted).toContainEqual({ said: coverWaitsLine(OPERATOR) });
    // A question the role answers goes to the model, which is told what it may not agree for the operator.
    expect(await room.hear('What is on the agenda today?')).toEqual([REPLY]);
    expect(room.told.some((text) => text.includes('Never agree a price'))).toBe(true);
    // A time stays a booking hold, so it is not a commitment of the operator's.
    expect(asksToCommit('Can we agree to meet again on Thursday at three?')).toBe(false);
    expect(asksToCommit('Will you promise Sam will sign the contract?')).toBe(true);
  });

  it('S19.36: "please stop hosting" gets one acknowledgement, then notes only for the rest of the meeting', async () => {
    const room = await covering();
    await room.stepIn();
    expect(await room.hear('Please stop hosting, we will wait for Sam.', OPERATOR)).toEqual([COVER_STOP_LINE]);
    expect(room.stops()).toBe(1);
    expect(room.behaviour.covering()).toBe(false);
    const calls = room.scripted.modelCalls.length;
    // Whatever is said, by its name or not, gets nothing more than notes.
    expect(await room.hear('Robin, what is on the agenda?')).toEqual([]);
    expect(await room.hear('Can you agree a price of two thousand dollars?')).toEqual([]);
    expect(await room.hear('Robin, please stop hosting.', OPERATOR)).toEqual([]);
    expect(room.scripted.modelCalls.length).toBe(calls);
    expect(room.stops()).toBe(1);
    // It cannot start hosting again in this meeting.
    expect(room.behaviour.stepIn()).toEqual([]);
    expect(room.behaviour.stance()).toBe('meeting');
    // "Well, wait" is not "we will wait".
    expect(asksToStopHosting('Well, wait a second, I have a question.')).toBe(false);
    expect(asksToStopHosting("We'll just wait for Sam.")).toBe(true);
  });

  it('S19.36, PANT-4524: a guest cannot stop it hosting; they hear once whose that is', async () => {
    const room = await covering();
    await room.stepIn();
    expect(await room.hear('Please stop hosting, we will wait for Sam.')).toEqual([
      meetingNotYoursLine('Example Studio'),
    ]);
    expect(await room.hear('Robin, please stop hosting.')).toEqual([]);
    expect([room.stops(), room.behaviour.covering()]).toEqual([0, true]);
  });

  it('S19.36: the room stop is the live state `stopped` with `room_stop`, and only ever takes hosting away', () => {
    const clock = meetingClock();
    const events: { data: { step: string; why?: string } }[] = [];
    let stepped = 0;
    const cover = attachCoverAsk({
      meetingId: 'm-1',
      startsAt: clock.now(),
      afterMinutes: 5,
      timeZone: 'UTC',
      spokenName: OPERATOR,
      clock,
      publish: (event) => events.push(event as never),
      speak: async () => {},
      leave: async () => {},
      stepIn: () => {
        stepped += 1;
      },
      warn: () => {},
    });
    // Not hosting yet: a stop from the room changes nothing.
    expect(cover.stopHosting()).toBe(false);
    cover.people(2);
    clock.elapse(5 * MINUTE);
    expect(stepped).toBe(1);
    expect(events.map((e) => e.data.step)).toEqual(['asked', 'started']);
    expect(cover.stopHosting()).toBe(true);
    expect(cover.status().phase).toBe('notes');
    expect(events.at(-1)?.data).toMatchObject({ step: 'stopped', why: 'room_stop' });
    expect(cover.stopHosting()).toBe(false);
    expect(stepped).toBe(1);
    cover.close();
  });
});
