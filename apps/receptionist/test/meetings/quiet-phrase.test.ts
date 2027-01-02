// PANT-4524: which words in the room are a request to the assistant to be quiet. A fixed matcher, no model.
// Invented sentences and names.
import { describe, expect, it } from 'vitest';
import { UNNAMED_SPEAKER } from '../../src/contracts/meeting.js';
import { createCaptionWatch } from '../../src/meetings/behaviour/caption-watch.js';
import {
  createOperatorVoice,
  decideCommand,
  MEETING_COMMANDS,
  type VoiceRole,
} from '../../src/meetings/behaviour/commands.js';
import { captionOf, commandIn, liveOrderIn, orderLeadIn } from '../../src/meetings/behaviour/quiet-phrase.js';

const HUSHES = ['quiet_rest', 'quiet_now', 'only_notes'];
const commandOf = (text: string, justSpoke = false, people: readonly string[] = []) =>
  commandIn(text, { receptionistName: 'Robin', justSpoke, people })?.command;
const named = (text: string) => HUSHES.includes(commandOf(text) ?? '');
const after = (text: string, people: readonly string[] = []) => HUSHES.includes(commandOf(text, true, people) ?? '');

describe('a request to be quiet', () => {
  it.each([
    'Robin, be quiet for the rest of the call, please.',
    'Robin be quiet for the rest of the call please',
    'Robin, can you please be quiet? We need to talk about the kitchen.',
    'Hey Robin, please stop talking.',
    'Please be quiet, Robin.',
    'OK Robin, shut up.',
    'Robin, just listen from now on.',
    'Robin, I want you to stay silent until we are done.',
    "Robin, please don't say anything else.",
    'Robin! Quiet, please.',
    'Robin, would you mind not talking?',
    'Assistant, be quiet.',
    'Thank you, Robin. Be quiet now.',
    'Robin, stop interrupting us.',
    'Robin, hold on, please go on mute.',
  ])('with its name in it: %s', (text) => {
    expect(named(text)).toBe(true);
  });

  it.each([
    'Be quiet for the rest of the call, please.',
    'Please stop talking.',
    'OK, shut up now.',
    'Could you be quiet for a moment?',
    'No, no. Please just listen.',
  ])('without a name it counts only right after its own words: %s', (text) => {
    expect(after(text)).toBe(true);
    expect(named(text)).toBe(false);
  });

  it.each([
    'Sam, be quiet.',
    'Be quiet, Sam.',
    'Sam be quiet please',
    'Please stop talking, Uncle Lee.',
    'Everybody, be quiet.',
  ])('said to somebody else it does not: %s', (text) => {
    expect(after(text)).toBe(false);
    expect(after(text, ['Sam Sample'])).toBe(false);
  });

  it.each(['Sam, be quiet! Robin, go on with the list.', 'Sam, be quiet, Robin is talking.'])(
    'nor when it is only named beside it: %s',
    (text) => {
      expect(named(text)).toBe(false);
      expect(after(text)).toBe(false);
    },
  );

  it.each([
    'The library told us to be quiet and we laughed.',
    'My son cannot be quiet for a minute.',
    'It was very quiet in the studio last week.',
    'Robin was so quiet yesterday.',
    'Robin, do not be quiet, tell us the date.',
    'Robin, keep quiet about the price when they come in.',
    'I had to stop talking to the painter.',
    'Robin, stop recording.',
    'Robin, are quiet rooms better for recordings?',
  ])('a story about being quiet does not: %s', (text) => {
    expect(named(text)).toBe(false);
    expect(after(text)).toBe(false);
  });

  it('a known person in the text makes it theirs, wherever the name stands', () => {
    expect(after('Be quiet. Sam wants to say something.', ['Sam Sample'])).toBe(false);
    expect(commandOf('Robin, be quiet. Sam wants to say something.', false, ['Sam Sample'])).toBe('quiet_rest');
  });
});

/** What the operator says, and what it is to an assistant called Robin that spoke a moment ago. */
const TABLE: readonly (readonly [string, string | undefined])[] = [
  ['Robin, be quiet for the rest of the meeting.', 'quiet_rest'],
  ['Robin, be quiet, please.', 'quiet_rest'],
  ['Robin, shut up.', 'quiet_rest'],
  ['Robin, stop talking for the rest of the call.', 'quiet_rest'],
  ['Robin, stop talking from now on.', 'quiet_rest'],
  ['Robin, no more talking for this call.', 'quiet_rest'],
  ['Robin, stop.', 'quiet_now'],
  ['Robin, stop talking.', 'quiet_now'],
  ["Robin, that's enough.", 'quiet_now'],
  ['Robin, give us a minute, please.', 'quiet_now'],
  ['Robin, give me a second.', 'quiet_now'],
  ['Robin, be quiet for a moment.', 'quiet_now'],
  ['Robin, please stop talking for now.', 'quiet_now'],
  ['Robin, be quiet for ten minutes.', 'quiet_now'],
  ['Robin, just listen for a minute.', 'quiet_now'],
  ['Please be quiet.', 'quiet_now'],
  ['Robin, only take notes, please.', 'only_notes'],
  ['Robin, just listen from now on.', 'only_notes'],
  ['Robin, you can speak again.', 'speak_again'],
  ['Robin, you may talk.', 'speak_again'],
  ['OK Robin, feel free to join in again.', 'speak_again'],
  ['Robin, speak again.', 'speak_again'],
  ['You can speak now.', undefined],
  ['Sam, you can speak now.', undefined],
  ['You can talk again.', undefined],
  ['Give me a second.', undefined],
  ['Can you give us a minute?', undefined],
  ['Stop.', undefined],
  ["That's enough.", undefined],
  ['Robin, give us a minute of your summary.', undefined],
  ['Robin, stop recording.', undefined],
  ['Robin, stop the timer at ten.', undefined],
  ['Robin, take part again and run the meeting.', undefined],
  ['Robin, run it for us, please.', undefined],
  ['Robin, please answer Sam.', undefined],
  ['Robin, what did Sam say about being quiet?', undefined],
  ['Robin said we should just listen.', undefined],
  ['The dog would not stop, so we went home.', undefined],
  ['Sam, stop talking.', undefined],
  ['Let us stop here for today.', undefined],
  ['We were quiet for ten minutes and then we laughed.', undefined],
  ['Robin, tell us when we should stop.', undefined],
  ['I told him to shut up and he did.', undefined],
  ['Robin, is it quiet where you are?', undefined],
  ['Give Robin a minute, please.', undefined],
  // Said to it in other words, each with one that only looks like it.
  ['Robin, not now.', 'quiet_now'],
  ['Robin, not now but tomorrow we paint.', undefined],
  ['Not now, we are eating.', undefined],
  ['Robin, let me finish.', 'quiet_now'],
  ['Let me finish, Robin.', 'quiet_now'],
  ['Robin, let us talk.', 'quiet_now'],
  ['Robin, let me finish the list for you.', undefined],
  ['Robin, let me know when you finish.', undefined],
  ['Let me finish.', undefined],
  ['Robin, mute.', 'quiet_now'],
  ['Robin, please mute.', 'quiet_now'],
  ['Robin, mute the music.', undefined],
  ['Robin, are we on mute?', undefined],
  ['Robin, thank you, that is enough for now.', 'quiet_now'],
  ['Robin, thank you, that is enough paint for now.', undefined],
  ['Thank you, that is enough for now.', undefined],
  // Its name, misheard: enough to be quiet, not to speak again.
  ['Raban, be quiet.', 'quiet_rest'],
  ['Raban be quiet', 'quiet_rest'],
  ['Hey Raban, stop talking.', 'quiet_now'],
  ['Raban, you can speak again.', undefined],
  ['Raban, what is the plan?', undefined],
  ['Robert, be quiet.', undefined],
  // What somebody else said.
  ['He told her: be quiet! Robin, what do you think?', undefined],
  ['She said, "Be quiet!" Robin, go on.', undefined],
  ['He said "Robin, be quiet".', undefined],
  ['Sam told me something. Robin, be quiet.', 'quiet_rest'],
  ['I heard what he said. Be quiet, Robin.', 'quiet_rest'],
  ['Robin, I said: be quiet!', 'quiet_rest'],
];

describe('the table of phrases', () => {
  it('has forty lines at least, half of them no command', () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(40);
    expect(TABLE.filter(([, command]) => command === undefined).length).toBeGreaterThanOrEqual(TABLE.length / 2);
  });

  it.each(TABLE)('%s is %s', (text, command) => {
    expect(commandOf(text, true)).toBe(command);
  });

  it('a word like its name is nobody else who is there', () => {
    expect(commandOf('Raban, be quiet.', false, ['Raban Sample'])).toBeUndefined();
  });

  it('a time that was said counts when it is longer than three minutes', () => {
    const forMs = (text: string) => commandIn(text, { receptionistName: 'Robin', justSpoke: false })?.forMs;
    expect(forMs('Robin, be quiet for ten minutes.')).toBe(10 * 60_000);
    expect(forMs('Robin, be quiet for half an hour.')).toBe(30 * 60_000);
    expect(forMs('Robin, be quiet for two minutes.')).toBeUndefined();
  });
});

describe('whose caption it is', () => {
  const rows = [
    { speaker: 'Avery Example', text: 'and that was the garden. robin be quite for the rest of the call please' },
    { speaker: 'Riley Example', text: 'We could go on with the kitchen, or with the hall.' },
    { speaker: 'You', text: 'Robin, be quiet for the rest of the call, please.' },
  ];
  it('one person has most of the words, written a little differently', () => {
    expect(captionOf(rows, 'Robin, be quiet for the rest of the call, please.', 'Robin')).toBe('Avery Example');
  });
  it('two people have them, or nobody: no name', () => {
    const twice = [...rows, { speaker: 'Riley Example', text: 'Robin, be quiet for the rest of the call.' }];
    expect(captionOf(twice, 'Robin, be quiet for the rest of the call, please.', 'Robin')).toBeUndefined();
    expect(captionOf(rows, 'Robin, stop talking.', 'Robin')).toBeUndefined();
  });
  it('only some of the words, or the words in another sentence: no name', () => {
    const of = (caption: string, text: string) =>
      captionOf([{ speaker: 'Avery Example', text: caption }], text, 'Robin');
    expect(of('so lets speak again on friday', 'Robin, speak again.')).toBeUndefined();
    expect(of('on friday you can speak again', 'Robin, you can speak again.')).toBeUndefined();
    expect(of('robin you can speak again', 'Robin, you can speak again.')).toBe('Avery Example');
    expect(of('okay raban you can speak again', 'Robin, you can speak again.')).toBe('Avery Example');
    expect(of('you can speak again robin', 'Robin, you can speak again.')).toBe('Avery Example');
    expect(
      of('be quiet for the rest of the call he told us and we laughed', 'Robin, be quiet for the rest of the call.'),
    ).toBeUndefined();
  });
  it("the assistant's own name says nothing", () => {
    expect(captionOf([{ speaker: 'Riley Example', text: 'Robin' }], 'Robin, quiet.', 'Robin')).toBeUndefined();
  });
});

describe('who may give which command in the room', () => {
  const may = (role: VoiceRole, quietBy?: 'page' | 'voice') =>
    MEETING_COMMANDS.map((command) => decideCommand(role, command, quietBy));

  it.each<[VoiceRole, (string | undefined)[]]>([
    ['confirmed', ['quiet_rest', 'quiet_now', 'speak_again', 'only_notes', undefined, undefined, 'leave']],
    ['likely', ['quiet_rest', 'quiet_now', 'speak_again', 'only_notes', undefined, undefined, 'leave']],
    ['host', ['quiet_now', 'quiet_now', undefined, 'quiet_now', undefined, undefined, 'leave']],
    ['unsure', ['quiet_now', 'quiet_now', undefined, 'quiet_now', undefined, undefined, 'leave']],
    ['other', [undefined, undefined, undefined, undefined, undefined, undefined, 'leave']],
  ])('%s', (role, commands) => {
    expect(may(role)).toEqual(commands);
  });

  it('a quiet from the page is lifted by a confirmed operator only', () => {
    expect(decideCommand('likely', 'speak_again', 'page')).toBeUndefined();
    expect(decideCommand('confirmed', 'speak_again', 'page')).toBe('speak_again');
  });
});

describe('who spoke', () => {
  const room = {
    label: 'Avery Example' as string | undefined,
    tiles: ['Avery Example', 'Riley Example'] as string[] | undefined,
    names: ['Avery Example', 'Avery'],
    sent: true,
    away: false,
    hosts: [] as string[],
  };
  const voice = ({ tiles, names, sent, away, hosts }: typeof room) => {
    const operator = createOperatorVoice({
      names: () => names,
      sentByOperator: sent,
      staysAway: () => away,
      hosts: () => hosts,
    });
    operator.roster(tiles);
    return operator;
  };

  it.each<[string, Partial<typeof room>, VoiceRole]>([
    ['the one tile with one of the names, in a meeting the operator sent it to', {}, 'likely'],
    ['written another way', { label: 'AVERY  example', tiles: ['AVERY  example', 'Riley'] }, 'likely'],
    ['another tile', { label: 'Riley Example' }, 'other'],
    ['a voice without a name', { label: undefined }, 'unsure'],
    ['a voice the page calls a participant', { label: UNNAMED_SPEAKER }, 'unsure'],
    ['the name, in a room not known for everybody', { tiles: undefined }, 'unsure'],
    ['the name, on two tiles', { tiles: ['Avery Example', 'Avery Example'] }, 'unsure'],
    ['the name, in a meeting somebody else invited it to', { sent: false }, 'unsure'],
    ['the name, when the operator said they stay away', { away: true }, 'other'],
    // Nobody can say that it is not them (PANT-4524).
    ['no names set', { names: [] }, 'unsure'],
    [
      'a company behind the name',
      { label: 'Avery Example (Example Studio)', tiles: ['Avery Example (Example Studio)'] },
      'likely',
    ],
    ['a dash behind the name', { label: 'Avery Example - Studio', tiles: ['Avery Example - Studio'] }, 'likely'],
    ['a bar behind the name', { label: 'Avery Example | Studio', tiles: ['Avery Example | Studio'] }, 'likely'],
    ['the same with and without it', { tiles: ['Avery Example', 'Avery Example (Phone)'] }, 'unsure'],
    ['the first name only', { names: ['Avery Example'], label: 'Avery', tiles: ['Avery'] }, 'unsure'],
    ['an initial', { label: 'Avery E.', tiles: ['Avery E.'] }, 'unsure'],
    ['the other way round', { label: 'Example, Avery', tiles: ['Example, Avery'] }, 'unsure'],
    ['only a first name is known', { names: ['Avery'], label: 'Avery Example' }, 'unsure'],
    ['another person of that first name', { label: 'Avery Jones', tiles: ['Avery Jones'] }, 'other'],
    ['another person of that family name', { label: 'Riley Example', tiles: ['Riley Example'] }, 'other'],
    [
      'the whole name with more in it',
      { label: 'Avery-Example Jones', tiles: ['Avery-Example Jones', 'Avery Example'] },
      'unsure',
    ],
    ['a name that only begins like one', { label: 'Avery Exampleton', tiles: ['Avery Exampleton'] }, 'other'],
    ['a host mark, where a way in gives one', { label: 'Riley Example', hosts: ['Riley Example'] }, 'host'],
  ])('%s', (_what, change, role) => {
    const now = { ...room, ...change };
    expect(voice(now).who(now.label)).toBe(role);
  });

  it('"This is me" confirms one person, for as long as their tile is there', () => {
    const operator = voice({ ...room, names: [], sent: false, away: true });
    expect(operator.sign()).toEqual({ sign: 'unknown', named: false });
    expect(operator.confirm('Riley Example')).toBe('Riley Example');
    expect(operator.who('Riley Example')).toBe('confirmed');
    expect(operator.sign()).toEqual({ sign: 'confirmed', n: 1, named: true });
    operator.roster(['Riley Example', 'Riley Example']);
    expect(operator.who('Riley Example')).toBe('unsure');
    operator.roster(['Avery Example']);
    operator.roster(['Avery Example', 'Riley Example']);
    expect(operator.who('Riley Example')).toBe('other');
  });

  it('a name nobody has, or two people have, confirms nobody', () => {
    const operator = voice({ ...room, tiles: ['Sam', 'Sam'], names: [] });
    expect([operator.confirm('Sam'), operator.confirm('Lee')]).toEqual([undefined, undefined]);
  });

  it('drops presentation tiles before comparing and counting', () => {
    const operator = voice({
      ...room,
      tiles: ['Avery Example', 'Avery Example (Presentation)', 'Riley Example'],
    });
    expect(operator.who('Avery Example')).toBe('likely');
    expect(operator.present()).toBe('there');
    operator.roster(['Avery Example', 'Avery Example is presenting', 'Riley Example']);
    expect(operator.who('Avery Example')).toBe('likely');
    operator.roster(['Avery Example', "Avery Example's presentation", 'Riley Example']);
    expect(operator.who('Avery Example')).toBe('likely');
  });

  it('matches tile and caption names by bareName when unique', () => {
    const withPronouns = voice({
      ...room,
      tiles: ['Avery Example (they/them)', 'Riley Example'],
    });
    expect(withPronouns.who('Avery Example')).toBe('likely');
    const withCompanyCaption = voice({
      ...room,
      tiles: ['Avery Example', 'Riley Example'],
    });
    expect(withCompanyCaption.who('Avery Example (Example Studio)')).toBe('likely');
    // Ambiguous when two tiles share the bare name: never promotes either to confirmed.
    const two = voice({
      ...room,
      tiles: ['Avery Example (A)', 'Avery Example (B)'],
    });
    expect(two.confirm('Avery Example (A)')).toBe('Avery Example (A)');
    expect(two.who('Avery Example')).toBe('unsure');
    expect(two.who('Avery Example (B)')).toBe('unsure');
  });
});

describe('review s48b phrase, lead-in, live-order, watch and mishearing fixes', () => {
  it('accepts "be quite" at the end of a request and collapses repeated words', () => {
    expect(commandIn('Marlow, be quite.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Marlow be quite please', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(
      commandIn('Marlow, be quite honest with me.', { receptionistName: 'Marlow', justSpoke: false }),
    ).toBeUndefined();
    expect(commandIn('Marlow be be quiet', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Marlow, please, be, be quiet.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Marlow, Marlow, be quiet.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(captionOf([{ speaker: 'Avery Example', text: 'Marlow be quite' }], 'Marlow, be quiet.', 'Marlow')).toBe(
      'Avery Example',
    );
    expect(
      captionOf([{ speaker: 'Avery Example', text: 'Marlow please be quiet' }], 'Marlow, be quiet.', 'Marlow'),
    ).toBe('Avery Example');
  });

  it('reads duration only from the clause that holds the order', () => {
    for (const text of [
      "Marlow, stop. We don't have time today.",
      'Marlow, give us a minute, we have a lot to do today.',
      'Marlow, stop, we talk about it in the meeting tomorrow.',
      'Marlow, let me finish, we are here for the meeting.',
      'Marlow, not now, I do not want that any more.',
      'Marlow, stop talking. Riley, can we do it from now on by mail?',
      'Marlow, stop. The train takes two hours, so we sit there for two hours.',
    ]) {
      expect(commandIn(text, { receptionistName: 'Marlow', justSpoke: false })).toEqual({
        command: 'quiet_now',
        named: true,
      });
    }
    expect(
      commandIn('Marlow, stop talking, for the rest of the call.', { receptionistName: 'Marlow', justSpoke: false }),
    ).toEqual({ command: 'quiet_rest', named: true });
    expect(commandIn('Marlow, be quiet for five minutes.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_now',
      named: true,
      forMs: 5 * 60_000,
    });
  });

  it('does not take capability or hypothetical questions as orders', () => {
    for (const text of [
      'Marlow, will you be quiet when Riley comes?',
      'Marlow, can you stay quiet in a meeting?',
      'Marlow, can you be silent as well?',
      'Marlow, would you be quiet if I asked you?',
      'Marlow, you can go mute, right?',
      'You can go mute, Marlow, right?',
      'You can go mute, right, Marlow?',
      'Marlow, you should be quiet when guests talk, is that how it works?',
      'Marlow, you should be quite okay.',
      'Marlow, you can be quite ok.',
    ]) {
      expect(commandIn(text, { receptionistName: 'Marlow', justSpoke: false })).toBeUndefined();
    }
    expect(commandIn('You can go mute, Marlow.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
  });

  it('detects unfinished named lead-ins and complete live-caption orders', () => {
    expect(orderLeadIn('Desk,', { receptionistName: 'Desk' })).toBe('Desk');
    expect(orderLeadIn('So that is it. Marlow,', { receptionistName: 'Marlow' })).toBe('Marlow');
    expect(orderLeadIn('Marlow, can you please', { receptionistName: 'Marlow' })).toBe('Marlow, can you please');
    expect(orderLeadIn('Marlow, be', { receptionistName: 'Marlow' })).toBe('Marlow, be');
    expect(orderLeadIn('Marlow, be.', { receptionistName: 'Marlow' })).toBe('Marlow, be');
    expect(orderLeadIn('Marlow, can you.', { receptionistName: 'Marlow' })).toBe('Marlow, can you');
    expect(orderLeadIn("Marlow, don't.", { receptionistName: 'Marlow' })).toBe("Marlow, don't");
    expect(orderLeadIn('Marlow, be,', { receptionistName: 'Marlow' })).toBe('Marlow, be');
    expect(orderLeadIn('Marlow, what colour is the gate?', { receptionistName: 'Marlow' })).toBeUndefined();

    expect(liveOrderIn('Marlow, be quiet. Riley, word0', { receptionistName: 'Marlow' })).toEqual({
      order: 'Marlow, be quiet.',
      endWordCount: 3,
    });
    expect(liveOrderIn('Marlow, be quiet.', { receptionistName: 'Marlow' })).toBeUndefined();
    expect(
      liveOrderIn('Marlow, stop talking for the rest of the call', { receptionistName: 'Marlow' }),
    ).toBeUndefined();
    expect(liveOrderIn('Marlow, be quiet for the next ten minutes', { receptionistName: 'Marlow' })).toBeUndefined();
    expect(liveOrderIn('Marlow, be quiet for just a few minutes', { receptionistName: 'Marlow' })).toBeUndefined();
    expect(liveOrderIn('Marlow, be quiet, for two', { receptionistName: 'Marlow' })).toBeUndefined();
    expect(
      liveOrderIn('Marlow, be quiet, for two minutes, Riley, we need to discuss the budget', {
        receptionistName: 'Marlow',
      }),
    ).toEqual({
      order: 'Marlow, be quiet, for two minutes,',
      endWordCount: 6,
    });
    expect(liveOrderIn('Marlow be quiet Riley we need to talk about the gate', { receptionistName: 'Marlow' })).toEqual(
      {
        order: 'marlow be quiet',
        endWordCount: 3,
      },
    );
    expect(
      liveOrderIn('Marlow, you can speak again. The gate is green.', { receptionistName: 'Marlow' }),
    ).toBeUndefined();
    expect(
      liveOrderIn('Marlow, be quiet about the price. Riley, check.', { receptionistName: 'Marlow' }),
    ).toBeUndefined();
  });

  it('handles repeated words and mid-row edits in CaptionWatch', () => {
    let now = 0;
    const watch = createCaptionWatch({ now: () => now });
    watch.look([]);
    now = 1_000;
    watch.look([{ speaker: 'Avery Example', text: 'Marlow be quiet' }]);
    now = 9_000;
    watch.look([{ speaker: 'Avery Example', text: 'Marlow be quiet. Marlow be quiet' }]);
    expect(watch.since(9_500)).toEqual([{ speaker: 'Avery Example', text: 'marlow be quiet' }]);

    const edited = createCaptionWatch({ now: () => now });
    now = 0;
    edited.look([]);
    now = 1_000;
    edited.look([{ speaker: 'Avery Example', text: 'so there the gate is' }]);
    now = 9_000;
    edited.look([{ speaker: 'Avery Example', text: 'So their gate is Marlow be quiet' }]);
    expect(edited.since(9_500)).toEqual([{ speaker: 'Avery Example', text: 'marlow be quiet' }]);
  });

  it('handles safe possessive and homophone name mishearings without false positives', () => {
    expect(commandIn('Marlows, be quiet.', { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn("Marlow's be quiet", { receptionistName: 'Marlow', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Kacie be quiet', { receptionistName: 'Kacey', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Fay, be quiet.', { receptionistName: 'Faye', justSpoke: false })).toEqual({
      command: 'quiet_rest',
      named: true,
    });
    expect(commandIn('Joseph, be quiet.', { receptionistName: 'Kacey', justSpoke: false })).toBeUndefined();
    expect(commandIn('Hamburg, be quiet', { receptionistName: 'Marlow', justSpoke: false })).toBeUndefined();
  });
});
