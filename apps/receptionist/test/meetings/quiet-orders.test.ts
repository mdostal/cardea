// PANT-4524: which order to be quiet holds when several come at once, late, or from somebody else, and when a quiet is
// over although nobody lifted it. The rules alone, on a clock of their own; invented names and sentences.
import type { ContactRef } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { ConversationHost, LiveConversation } from '../../src/contracts/channel.js';
import {
  type CaptionRow,
  createMeetingBehaviour,
  type MeetingBehaviourDeps,
  type ToldInRoom,
} from '../../src/meetings/behaviour/behaviour.js';
import {
  createOperatorVoice,
  NAME_WAIT_MS,
  OPERATOR_GONE_MS,
  QUIET_NOW_MS,
} from '../../src/meetings/behaviour/commands.js';
import {
  MEETING_QUIET_LINE,
  meetingNotPersonLine,
  meetingNotYoursLine,
  meetingRecordingAnswer,
} from '../../src/meetings/behaviour/lines.js';
import { settle } from './rig.js';

const OPERATOR = 'Avery Example';
const GUEST = 'Riley Sample';
const QUIET = 'Robin, be quiet.';
const REST = 'Robin, be quiet for the rest of the call.';
const SPEAK = 'Robin, you can speak again.';
const HELPS = 'It is on page two.';
const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture', assurance: 'claimed' });
const MINUTE = 60_000;

/** A meeting of the operator and a guest, whose words come with a name or without one. */
async function room(more: Partial<MeetingBehaviourDeps> = {}) {
  let now = 1_000_000;
  let timers: { at: number; fn: () => void }[] = [];
  const told: ToldInRoom[] = [];
  const operator = createOperatorVoice({ names: () => [OPERATOR], sentByOperator: true });
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: 'Robin', answersFor: 'Example Studio' },
    listen: 'conversation',
    clock: {
      now: () => now,
      setTimeout: (fn, ms) => timers.push({ at: now + ms, fn }),
    },
    operator,
    told: (one) => void told.push(one),
    ...more,
  });
  const inner = {
    sessionId: 'fixture',
    async *handler() {
      yield {
        type: 'reply' as const,
        reply: { sessionId: 'fixture', parts: [{ type: 'text' as const, text: HELPS, origin: 'model' as const }] },
      };
    },
    signal: new AbortController().signal,
    tick: () => undefined,
    outcome: () => undefined,
  } as unknown as LiveConversation;
  const host: ConversationHost = behaviour.wrap({ begin: async () => inner });
  const talk = await host.begin({ channelSessionRef: 'fixture', contact: CONTACT });
  behaviour.roster([OPERATOR, GUEST], true);
  behaviour.people(2);
  behaviour.joined({ reportsParticipants: true });
  behaviour.captions([]);
  const pass = async (ms: number) => {
    now += ms;
    const due = timers.filter(({ at }) => at <= now);
    timers = timers.filter(({ at }) => at > now);
    for (const { fn } of due) fn();
    await settle();
  };
  return {
    behaviour,
    operator,
    told,
    pass,
    hear: (text: string, speaker?: string) => behaviour.hearCommand(text, speaker),
    captions: (...rows: CaptionRow[]) => behaviour.captions(rows),
    /** Said, and what it says to that. */
    async say(text: string, speaker?: string): Promise<string[]> {
      behaviour.hearCommand(text, speaker);
      if (speaker !== undefined) talk.noteSpeaker?.(speaker);
      const out: string[] = [];
      const turn = {
        sessionId: 'fixture',
        contact: CONTACT,
        modality: 'text' as const,
        parts: [{ type: 'text' as const, text, origin: 'party' as const }],
      };
      for await (const event of talk.handler(turn, new AbortController().signal))
        if (event.type === 'reply')
          out.push(event.reply.parts.map((part) => ('text' in part ? part.text : '')).join(''));
      return out;
    },
  };
}

describe('a name that comes late', () => {
  it('does not shorten what the operator said meanwhile', async () => {
    const { behaviour, hear, pass } = await room();
    hear(QUIET);
    await pass(500);
    hear(REST, OPERATOR);
    await pass(NAME_WAIT_MS);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    await pass(4 * MINUTE);
    expect(behaviour.quieted()).toBe(true);
  });

  it('of a guest does not take it back either', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(QUIET);
    await pass(500);
    hear(REST, OPERATOR);
    captions({ speaker: GUEST, text: 'Robin be quiet' });
    await pass(100);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
  });

  it('leaves the quiet the page set meanwhile', async () => {
    const { behaviour, hear, pass } = await room();
    hear(QUIET);
    await pass(500);
    behaviour.setQuiet({ kind: 'rest', by: 'page' });
    await pass(NAME_WAIT_MS);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'page' });
  });

  it('does not make it quiet again once it was let speak', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(REST);
    await pass(500);
    behaviour.setQuiet(undefined);
    expect(behaviour.quieted()).toBe(false);
    captions({ speaker: OPERATOR, text: 'Robin be quiet for the rest of the call' });
    await pass(NAME_WAIT_MS);
    expect(behaviour.quieted()).toBe(false);
  });

  it('does not lift a quiet that was told after it', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(QUIET, OPERATOR);
    await pass(1_000);
    hear(SPEAK);
    await pass(500);
    hear(REST, OPERATOR);
    captions({ speaker: OPERATOR, text: 'Robin you can speak again' });
    await pass(NAME_WAIT_MS);
    expect(behaviour.quiet()?.kind).toBe('rest');
  });

  it('of a guest: a voice that speaks by itself is let in again', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(QUIET);
    await pass(500);
    captions({ speaker: GUEST, text: 'Robin be quiet' });
    await pass(100);
    expect(behaviour.quieted()).toBe(false);
    expect(behaviour.speaksAgain()).toBe(true);
  });
});

describe('the same words of two people', () => {
  it('are two orders: the guest gets the line, the operator is obeyed', async () => {
    const { behaviour, hear } = await room();
    hear(QUIET, GUEST);
    expect(behaviour.quieted()).toBe(false);
    hear(QUIET, OPERATOR);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
  });

  it('and the same words of one, by two paths, are carried out once', async () => {
    const { hear, told, say } = await room();
    hear(QUIET, OPERATOR);
    hear(QUIET, OPERATOR);
    expect(await say(QUIET, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(told).toHaveLength(1);
  });
});

describe('the operator has left', () => {
  const HOW = 'Robin, where is the plan?';
  /** Told to be quiet for the rest, and then the operator goes. */
  async function left(set: 'voice' | 'page' = 'voice') {
    const one = await room();
    if (set === 'voice') await one.say(REST, OPERATOR);
    else one.behaviour.setQuiet({ kind: 'rest', by: 'page' });
    one.behaviour.roster([GUEST], true);
    one.behaviour.people(1);
    return one;
  }

  it('for a while: a guest who calls it by name gets an answer, and it is no longer quiet', async () => {
    const { behaviour, say, pass, told } = await left();
    await pass(OPERATOR_GONE_MS);
    expect(await say('Hello? Is anybody there?', GUEST)).toEqual([]);
    expect(await say(HOW, GUEST)).toEqual([HELPS]);
    expect(behaviour.quieted()).toBe(false);
    expect(told.at(-1)).toMatchObject({ command: 'speak_again', operatorLeft: true });
  });

  it('for a moment only, or back again: it stays quiet', async () => {
    const { behaviour, say, pass } = await left();
    await pass(OPERATOR_GONE_MS - 1_000);
    expect(await say(HOW, GUEST)).toEqual([]);
    behaviour.roster([OPERATOR, GUEST], true);
    await pass(OPERATOR_GONE_MS);
    expect(await say(HOW, GUEST)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
  });

  it.each([
    ['nobody can say who is there', [GUEST], false],
    ['somebody there could be them', ['Avery', GUEST], true],
  ])('%s: it stays quiet', async (_what, names, complete) => {
    const { behaviour, say, pass } = await left();
    behaviour.roster(names, complete);
    await pass(2 * OPERATOR_GONE_MS);
    expect(await say(HOW, GUEST)).toEqual([]);
  });

  it('a quiet that the page set stays', async () => {
    const { behaviour, say, pass } = await left('page');
    await pass(10 * MINUTE);
    expect(await say(HOW, GUEST)).toEqual([]);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'page' });
  });
});

describe('while it is quiet, asked of it', () => {
  const RECORDS = meetingRecordingAnswer({ notes: true, audio: false }, 'Example Studio');
  it.each(['voice', 'page'] as const)('set by the %s: whether it records and what it is are answered', async (set) => {
    const { behaviour, say } = await room();
    if (set === 'voice') await say(REST, OPERATOR);
    else behaviour.setQuiet({ kind: 'rest', by: 'page' });
    expect(await say('Robin, are you recording this?', GUEST)).toEqual([RECORDS]);
    expect(await say('Is the assistant recording us?', GUEST)).toEqual([RECORDS]);
    expect(await say('Robin, are you a person?', GUEST)).toEqual([meetingNotPersonLine('Robin', 'Example Studio')]);
    // Not asked of it, or no question.
    expect(await say('Are you recording this on your phone, Sam?', GUEST)).toEqual([]);
    expect(await say('Robin, please record our voices.', GUEST)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
  });

  it('with one other person there, its name is not needed', async () => {
    const { behaviour, say } = await room();
    await say(REST, OPERATOR);
    behaviour.people(1);
    expect(await say('Is this being recorded?', GUEST)).toEqual([RECORDS]);
  });
});

describe('who lifts a quiet', () => {
  it('the operator who was there all the while', async () => {
    const { behaviour, hear, say, pass } = await room();
    await say(REST, OPERATOR);
    await pass(MINUTE);
    behaviour.roster([OPERATOR, GUEST, 'Sam Nobody'], true);
    hear(SPEAK, OPERATOR);
    expect(behaviour.quieted()).toBe(false);
  });

  it('not a guest who took the name afterwards, and nothing is said to that', async () => {
    const { behaviour, say } = await room();
    await say(REST, OPERATOR);
    behaviour.roster([GUEST], true);
    behaviour.roster([OPERATOR], true);
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
    // Telling it to be quiet again does not make them the one who told it first.
    await say(REST, OPERATOR);
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
  });

  it('not a guest who took it while the operator was still there, and then they left', async () => {
    const { behaviour, say } = await room();
    await say(REST, OPERATOR);
    // Two tiles of one name are one name on the page, and somebody is missing.
    behaviour.roster([OPERATOR], false);
    behaviour.roster([OPERATOR], true);
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
  });

  it('nor when that person had tapped "This is me" before', async () => {
    const { behaviour, operator, say } = await room();
    operator.confirm(OPERATOR);
    await say(REST, OPERATOR);
    behaviour.roster([OPERATOR], false);
    behaviour.roster([OPERATOR], true);
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
  });

  it('somebody else who comes in, unread for a moment, changes nothing', async () => {
    const { behaviour, say } = await room();
    await say(REST, OPERATOR);
    behaviour.roster([OPERATOR, GUEST], false);
    behaviour.roster([OPERATOR, GUEST, 'Sam Nobody'], true);
    expect(await say(SPEAK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
  });

  it('after a restart nobody knows who was there: only a confirmed operator', async () => {
    const { behaviour, operator, say } = await room({ quiet: { kind: 'rest', by: 'voice' } });
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
    expect(behaviour.quieted()).toBe(true);
    operator.confirm(OPERATOR);
    expect(await say(SPEAK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
  });
});

describe('a voice without a name', () => {
  it('does not get the name of an old caption', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(REST, OPERATOR);
    captions({ speaker: OPERATOR, text: 'Robin you can speak again' });
    await pass(20_000);
    hear(SPEAK);
    await pass(NAME_WAIT_MS);
    expect(behaviour.quieted()).toBe(true);
  });

  it('nor of an old line in a caption that goes on', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(REST, OPERATOR);
    captions({ speaker: OPERATOR, text: 'Robin you can speak again' });
    await pass(20_000);
    captions({ speaker: OPERATOR, text: 'Robin, you can speak again. The gate is green' });
    hear(SPEAK);
    await pass(NAME_WAIT_MS);
    expect(behaviour.quieted()).toBe(true);
  });

  it('nor of one that only has some of the words', async () => {
    const { behaviour, hear, pass, captions } = await room();
    hear(REST, OPERATOR);
    hear('Robin, speak again.');
    captions({ speaker: OPERATOR, text: 'so lets speak again on friday' });
    await pass(NAME_WAIT_MS);
    expect(behaviour.quieted()).toBe(true);
  });

  it('nor the name it had for the same words before', async () => {
    const { behaviour, hear, say, pass, captions } = await room();
    hear(REST, OPERATOR);
    captions({ speaker: OPERATOR, text: 'Robin you can speak again' });
    expect(await say(SPEAK)).toEqual([MEETING_QUIET_LINE]);
    await say(REST, OPERATOR);
    await pass(20_000);
    hear(SPEAK);
    await pass(NAME_WAIT_MS);
    expect(behaviour.quieted()).toBe(true);
  });

  it('gets the name of the caption with the whole order, still being written', async () => {
    const { behaviour, hear, pass, captions } = await room();
    captions({ speaker: OPERATOR, text: 'and that was the garden' });
    await pass(20_000);
    hear(REST);
    await pass(1_000);
    captions({ speaker: OPERATOR, text: 'And that was the garden. Robin be quite for the rest' });
    await pass(200);
    captions({ speaker: OPERATOR, text: 'And that was the garden. Robin be quite for the rest of the call' });
    await pass(200);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
  });
});

describe('a tile that is not quite the name of the operator', () => {
  it.each([
    ['with a company behind it', `${OPERATOR} (Example Studio)`, 'rest', [MEETING_QUIET_LINE]],
    ['the first name only', 'Avery', 'now', []],
    ['a guest', GUEST, undefined, [meetingNotYoursLine('Example Studio')]],
  ])('%s', async (_what, tile, kind, says) => {
    const { behaviour, say } = await room();
    behaviour.roster([tile, 'Sam Nobody'], true);
    expect(await say(REST, tile)).toEqual(says);
    expect(behaviour.quiet()?.kind).toBe(kind);
  });

  it('recognises the operator when tile and caption differ by suffix or a presentation tile is shown', async () => {
    const a = await room();
    a.behaviour.roster([`${OPERATOR} (they/them)`, GUEST], true);
    expect(await a.say(QUIET, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(a.behaviour.quiet()?.kind).toBe('rest');

    const b = await room();
    b.behaviour.roster([OPERATOR, GUEST], true);
    expect(await b.say(QUIET, `${OPERATOR} (Example Studio)`)).toEqual([MEETING_QUIET_LINE]);
    expect(b.behaviour.quiet()?.kind).toBe('rest');

    const c = await room();
    c.behaviour.roster([OPERATOR, `${OPERATOR} (Presentation)`, GUEST], true);
    expect(await c.say(QUIET, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(c.behaviour.quiet()?.kind).toBe('rest');
    expect(await c.say(SPEAK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(c.behaviour.quieted()).toBe(false);
  });
});

describe('review s48b behaviour fixes', () => {
  it('combines a short pause after the name or unfinished lead-in into one named order', async () => {
    // Before the model answers: lead-in turn is suppressed and the order quiets immediately for the rest.
    const beforeAnswer = await room({ polite: true, operatorExpected: () => true });
    expect(beforeAnswer.hear('Robin.', OPERATOR)).toBe(false);
    expect(beforeAnswer.hear('be quiet.', OPERATOR)).toBe(true);
    expect(beforeAnswer.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(await beforeAnswer.say('Robin.', OPERATOR)).toEqual([]);
    expect(await beforeAnswer.say('be quiet.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);

    // After the model answers the lead-in: still combines as a named order ("rest", not a 3-minute pause).
    const afterAnswer = await room({ polite: true, operatorExpected: () => true });
    expect(await afterAnswer.say('Robin.', OPERATOR)).toEqual([HELPS]);
    expect(await afterAnswer.say('be quiet.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(afterAnswer.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });

    // Unfinished phrase lead-in.
    const unfinished = await room({ polite: true, operatorExpected: () => true });
    await unfinished.say('Robin, can you please', OPERATOR);
    expect(await unfinished.say('be quiet?', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(unfinished.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });

    // Never combines across two different speakers.
    const different = await room({ polite: true, operatorExpected: () => true });
    different.hear('Robin.', OPERATOR);
    expect(different.hear('be quiet.', GUEST)).toBe(false);
  });

  it('acts immediately on a complete named order in a growing caption without double-firing later', async () => {
    const { behaviour, told, captions, say } = await room({ polite: true, operatorExpected: () => true });
    captions({ speaker: OPERATOR, text: 'Robin, be quiet. Riley, word0' });
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(told).toHaveLength(1);
    captions({ speaker: OPERATOR, text: 'Robin, be quiet. Riley, word0 word1 word2' });
    expect(told).toHaveLength(1);
    // Finalized caption arrives seconds later: replies once and does not fire `told` a second time.
    expect(await say('Robin, be quiet. Riley, done.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(told).toHaveLength(1);
  });

  it('lets an operator present throughout lift their own quiet after roster becomes complete, and notifies on refusal', async () => {
    const refused: number[] = [];
    const { behaviour, say } = await room({ onLiftRefused: () => void refused.push(1) });
    behaviour.roster([OPERATOR, GUEST], false);
    await say(REST, OPERATOR);
    expect(behaviour.quiet()?.kind).toBe('now');
    behaviour.roster([OPERATOR, GUEST], true);
    await say(REST, OPERATOR);
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(await say(SPEAK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(behaviour.quieted()).toBe(false);
    expect(refused).toHaveLength(0);

    // Refused lift for a voice with the operator's name notifies the page; a guest does not.
    behaviour.setQuiet({ kind: 'rest', by: 'page' });
    expect(await say(SPEAK, GUEST)).toEqual([]);
    expect(refused).toHaveLength(0);
    expect(await say(SPEAK, OPERATOR)).toEqual([]);
    expect(refused).toHaveLength(1);
  });

  it('answers truth questions about what it is and whether it records in group, polite and quiet states', async () => {
    const recordingLine = meetingRecordingAnswer({ notes: true, audio: false }, 'Example Studio');
    const personLine = meetingNotPersonLine('Robin', 'Example Studio');
    for (const more of [{}, { polite: true, operatorExpected: () => true }]) {
      for (const [question, expected] of [
        ['Is the assistant recording us?', recordingLine],
        ['Are you recording this?', recordingLine],
        ['Is this being recorded?', recordingLine],
        ['Robin, are you recording this?', recordingLine],
        ['Are you a real person?', personLine],
        ['Robin, what are you?', personLine],
      ] as const) {
        const r = await room(more);
        expect(await r.say(question, GUEST)).toEqual([expected]);
        await r.say(QUIET, OPERATOR);
        expect(await r.say(question, GUEST)).toEqual([expected]);
      }
    }
  });

  it('does not truncate live orders with durations and refines duration if finalized differs', async () => {
    // Single-clause duration orders are not prematurely truncated in live captions.
    const restCase = await room();
    restCase.captions({ speaker: OPERATOR, text: 'Robin, stop talking for the rest of the call' });
    expect(restCase.behaviour.quiet()).toBeUndefined();
    expect(await restCase.say('Robin, stop talking for the rest of the call.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(restCase.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });

    const tenMin = await room();
    tenMin.captions({ speaker: OPERATOR, text: 'Robin, be quiet for the next ten minutes' });
    expect(tenMin.behaviour.quiet()).toBeUndefined();
    expect(await tenMin.say('Robin, be quiet for the next ten minutes.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(tenMin.behaviour.quiet()).toEqual({ kind: 'now', until: 1_000_000 + 10 * MINUTE, by: 'voice' });

    const twoMin = await room();
    twoMin.captions({ speaker: OPERATOR, text: 'Robin, be quiet, for two' });
    expect(twoMin.behaviour.quiet()).toBeUndefined();
    expect(await twoMin.say('Robin, be quiet, for two minutes.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(twoMin.behaviour.quiet()).toEqual({ kind: 'now', until: 1_000_000 + QUIET_NOW_MS, by: 'voice' });

    // If a live caption fired early and the finalized utterance refines the duration, update cleanly without double-speaking.
    const refined = await room();
    refined.captions({ speaker: OPERATOR, text: 'Robin, be quiet. Riley, word0' });
    expect(refined.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(await refined.say('Robin, be quiet, for ten minutes. Riley, word0.', OPERATOR)).toEqual([
      MEETING_QUIET_LINE,
    ]);
    expect(refined.behaviour.quiet()).toEqual({ kind: 'now', until: 1_000_000 + 10 * MINUTE, by: 'voice' });
  });

  it('combines punctuated lead-ins cleanly', async () => {
    for (const [lead, follow, kind] of [
      ['Robin, be.', 'quiet.', 'rest'],
      ['Robin, can you.', 'be quiet.', 'rest'],
      ["Robin, don't.", 'talk.', 'now'],
      ['Robin, be,', 'quiet.', 'rest'],
      ['Robin.', 'be quiet.', 'rest'],
    ] as const) {
      const r = await room({ polite: true, operatorExpected: () => true });
      expect(r.hear(lead, OPERATOR)).toBe(false);
      expect(r.hear(follow, OPERATOR)).toBe(true);
      expect(r.behaviour.quiet()?.kind).toBe(kind);
      expect(await r.say(lead, OPERATOR)).toEqual([]);
      expect(await r.say(follow, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    }
  });

  it('blocks guest spoofing of pendingLead on unlabelled STT while still combining same-speaker captions', async () => {
    // Guest says "Robin." on unlabelled STT, then Operator says "you can speak now" to a guest: must not combine.
    const spoofed = await room();
    await spoofed.say(REST, OPERATOR);
    expect(spoofed.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    spoofed.captions({ speaker: GUEST, text: 'Robin.' });
    expect(spoofed.hear('Robin.')).toBe(false);
    spoofed.captions({ speaker: GUEST, text: 'Robin.' }, { speaker: OPERATOR, text: 'you can speak now' });
    expect(spoofed.hear('you can speak now')).toBe(false);
    expect(spoofed.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });

    // Without any resolved speaker, two undefined speakers never combine.
    const unresolved = await room();
    expect(unresolved.hear('Robin.')).toBe(false);
    expect(unresolved.hear('be quiet.')).toBe(false);
    expect(unresolved.behaviour.quiet()).toBeUndefined();

    // Same operator resolved from captions combines cleanly on unlabelled STT.
    const legit = await room({ polite: true, operatorExpected: () => true });
    legit.captions({ speaker: OPERATOR, text: 'Robin.' });
    expect(legit.hear('Robin.')).toBe(false);
    legit.captions({ speaker: OPERATOR, text: 'Robin. Be quiet.' });
    expect(legit.hear('be quiet.')).toBe(true);
    expect(legit.behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(await legit.say('be quiet.')).toEqual([MEETING_QUIET_LINE]);
  });

  it('deduplicates finalized unlabelled STT utterances after a live-caption order', async () => {
    const { behaviour, told, captions, say, pass } = await room({ polite: true, operatorExpected: () => true });
    captions({ speaker: OPERATOR, text: 'Robin, be quiet. Riley, word0' });
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
    expect(told).toHaveLength(1);
    pass(16_000);
    captions({ speaker: OPERATOR, text: 'Robin, be quiet. Riley, word0 word1 word2 done.' });
    expect(await say('Robin, be quiet. Riley, word0 word1 word2 done.')).toEqual([MEETING_QUIET_LINE]);
    expect(told).toHaveLength(1);
  });

  it('does not suppress a live quiet order when an earlier question on the same row was already spoken', async () => {
    const { behaviour, captions, say } = await room();
    await say('Robin, what is the status?', OPERATOR);
    captions({ speaker: OPERATOR, text: 'Robin, what is the status?' });
    captions({ speaker: OPERATOR, text: 'Robin, what is the status? Robin, be quiet. Riley, check the numbers.' });
    expect(behaviour.quiet()).toEqual({ kind: 'rest', by: 'voice' });
  });

  it('keeps quietSince when quiet_now expires while voice only_notes is still active', async () => {
    const refused: number[] = [];
    const { behaviour, say, pass } = await room({ onLiftRefused: () => void refused.push(1) });
    expect(await say('Robin, just take notes.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(behaviour.stance()).toBe('notes');
    expect(await say('Robin, stop talking.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(behaviour.quiet()?.kind).toBe('now');
    pass(4 * MINUTE);
    expect(behaviour.quiet()).toBeUndefined();
    expect(behaviour.stance()).toBe('notes');
    expect(await say(SPEAK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    expect(behaviour.stance()).toBe('meeting');
    expect(refused).toHaveLength(0);
  });

  it('lets an unnamed recording truth answer finish when stance switches to notes mid-reply', async () => {
    const { behaviour } = await room();
    const right = behaviour.answerRight('Are you recording this?', GUEST);
    behaviour.choose({ stance: 'notes', answersToName: true });
    expect(right()).toBe(true);
  });
});
