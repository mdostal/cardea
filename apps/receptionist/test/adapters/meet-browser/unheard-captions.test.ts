// s48-all-heard: the captions of somebody the recognizer does not hear stay, also while it hears somebody else
// whose voice has no name; a caption whose words it wrote too is there once. Invented sentences and names.
import { expect, it, vi } from 'vitest';
import { meetingEars } from '../../../src/adapters/channel/meet-browser/ears.js';
import { meetingClock } from '../../meetings/rig.js';

function room() {
  const clock = meetingClock();
  const record: [string | undefined, string][] = [];
  const report = vi.fn();
  const ears = meetingEars(clock, ({ speaker, text }) => record.push([speaker, text]), vi.fn(), report, vi.fn());
  const finals: ((text: string) => void)[] = [];
  ears.start((final) => {
    finals.push(final);
    return { push: vi.fn(), close: vi.fn() };
  });
  const frame = (value: number, name?: string) =>
    ears.frame({
      id: 1,
      at: clock.now(),
      ...(name === undefined ? {} : { name }),
      audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64'),
    });
  return {
    record,
    report,
    /** The recognizer writes a line, of a voice without a name unless one is given. */
    writes(text: string, name?: string) {
      frame(1500, name);
      finals.at(-1)?.(text);
    },
    caption: (speaker: string, text: string) => ears.captions([{ speaker, text }]),
    quiet(ms: number) {
      for (let passed = 0; passed < ms; passed += 200) {
        clock.elapse(200);
        frame(0);
        ears.captions([]);
      }
    },
  };
}

const NOBODY = 'Participant';

it('keeps the captions of somebody it does not hear while it hears another without a name', () => {
  const m = room();
  for (const [heard, unheard] of [
    ['We painted the kitchen on Monday.', 'Robin, please be quiet for a moment.'],
    ['The hall comes next week.', 'I would rather have the hall in green.'],
    ['Green is fine with me.', 'Yes.'],
  ] as const) {
    m.writes(heard);
    m.caption('Sam', heard);
    m.caption('Alex', unheard);
    m.quiet(4000);
  }
  expect(m.record).toEqual([
    [NOBODY, 'We painted the kitchen on Monday.'],
    ['Alex', 'Robin, please be quiet for a moment.'],
    [NOBODY, 'The hall comes next week.'],
    ['Alex', 'I would rather have the hall in green.'],
    [NOBODY, 'Green is fine with me.'],
    ['Alex', 'Yes.'],
  ]);
  // The recognizer works: it is not given up for everybody.
  expect(m.report).not.toHaveBeenCalled();
});

it('keeps them whichever comes first, and also where only a few words are the same', () => {
  const m = room();
  m.caption('Alex', 'I think so too, but we should ask the neighbours before anybody starts.');
  m.writes('I think so.');
  m.caption('Sam', 'I think so.');
  m.quiet(4000);
  expect(m.record).toEqual([
    [NOBODY, 'I think so.'],
    ['Alex', 'I think so too, but we should ask the neighbours before anybody starts.'],
  ]);
  expect(m.report).not.toHaveBeenCalled();
});

it('keeps them when the caption of the voice without a name is missing', () => {
  const m = room();
  m.writes('The ladder is in the shed.');
  m.caption('Sam', 'The ladder is in the shed.');
  m.caption('Alex', 'Then I will bring the brushes.');
  m.quiet(12_000);
  m.writes('I can fetch it after lunch.');
  m.caption('Alex', 'No, leave it there until Friday.');
  m.quiet(4000);
  expect(m.record.map(([, text]) => text)).toEqual([
    'The ladder is in the shed.',
    'Then I will bring the brushes.',
    'I can fetch it after lunch.',
    'No, leave it there until Friday.',
  ]);
});

it('has a line once when both wrote it, also a little differently or in other pieces', () => {
  const m = room();
  // Another spelling, and a word less.
  m.writes('We painted the kitchen and the big hall on Monday.');
  m.caption('Sam', 'We painted the kitchen and a big hall Monday.');
  m.quiet(4000);
  // One caption, two lines of the recognizer; the caption came before the second.
  m.writes('The tiles arrive on Tuesday');
  m.caption('Sam', 'The tiles arrive on Tuesday and somebody has to open the gate for them.');
  m.quiet(1000);
  m.writes('and somebody must open the gate for them.');
  m.quiet(4000);
  // One line, two captions, with another person's in between who is heard too.
  m.writes('Could you look at the order for the new windows?');
  m.writes('Okay.');
  m.caption('Sam', 'Could you look');
  m.caption('Alex', 'Okay');
  m.caption('Sam', 'at the border for the new windows?');
  m.quiet(4000);
  expect(m.record.map(([, text]) => text)).toEqual([
    'We painted the kitchen and the big hall on Monday.',
    'The tiles arrive on Tuesday',
    'and somebody must open the gate for them.',
    'Could you look at the order for the new windows?',
    'Okay.',
  ]);
  expect(m.report).not.toHaveBeenCalled();
});

it('one short word of somebody does not take the beginning of what another says', () => {
  const m = room();
  m.writes('Okay, I will ask the neighbours.');
  m.writes('Okay.');
  m.caption('Alex', 'Okay.');
  m.caption('Sam', 'Okay, I will ask the neighbours.');
  m.quiet(4000);
  expect(m.record.map(([, text]) => text)).toEqual(['Okay, I will ask the neighbours.', 'Okay.']);
});

it('a voice with a name keeps its own: only that person counts as heard', () => {
  const m = room();
  m.writes('We painted the kitchen on Monday.', 'Sam');
  m.caption('Alex', 'We painted nothing at all yet.');
  m.quiet(4000);
  expect(m.record).toEqual([
    ['Sam', 'We painted the kitchen on Monday.'],
    ['Alex', 'We painted nothing at all yet.'],
  ]);
});

it('drops every piece of a caption in the wrong language, of somebody it heard before', () => {
  const m = room();
  m.writes('We can start now.');
  m.caption('Sam', 'We can start now.');
  m.caption('Alex', 'I will be right there.');
  m.quiet(12_000);
  m.writes('¿Dónde está la escalera grande, por favor?');
  m.caption('Sam', 'Don they star a lost colour a grand day.');
  m.caption('Sam', 'Poor for bore.');
  m.quiet(4000);
  expect(m.record.map(([, text]) => text)).toEqual([
    'We can start now.',
    'I will be right there.',
    '¿Dónde está la escalera grande, por favor?',
  ]);
});
