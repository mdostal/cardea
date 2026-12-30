// PANT-4294: the words that tell a caller the call is recorded. Fixed code puts them into any greeting, reads them
// back, and says the long sentence whenever it cannot tell that the caller was told plainly. Invented names only.
import { describe, expect, it } from 'vitest';
import {
  announceRecording,
  deniesRecording,
  longIsAdded,
  OWN_WORDING_MAX,
  ownWordingProblem,
  parseWording,
  RECORDING_ANNOUNCEMENT,
  SHORT_ANNOUNCEMENT,
  saysRecorded,
  spokenOpening,
  standaloneAnnouncement,
} from '../../src/recording/wording.js';

const short = (greeting?: string) => spokenOpening(announceRecording('short', greeting));

describe('the short wording inside a greeting', () => {
  it.each([
    [
      'Hi, this is Robin, the assistant of Example Studio. How can I help?',
      'Hi, this is Robin, the assistant of Example Studio, on a recorded line. How can I help?',
    ],
    ['Hello, you have reached Example Studio.', 'Hello, you have reached Example Studio, on a recorded line.'],
    ['Hey, Robin here. What do you need?', 'Hey, Robin here, on a recorded line. What do you need?'],
    [
      'Hi, this is Robin at Dr. Sample. Who is this?',
      'Hi, this is Robin at Dr. Sample, on a recorded line. Who is this?',
    ],
    // No name: after the one hello.
    ['Hello! How can I help?', 'Hello! This call is on a recorded line. How can I help?'],
    ['Welcome to our studio.', 'Welcome to our studio. This call is on a recorded line.'],
    // Nothing the statement can hang on, or a question at once: in front.
    ['How can I help?', 'This call is on a recorded line. How can I help?'],
    ['Hi, who is this?', 'This call is on a recorded line. Hi, who is this?'],
    ['Grüezi, wie kann ich helfen?', 'This call is on a recorded line. Grüezi, wie kann ich helfen?'],
    // A caller who is known, and a holiday.
    [
      'Good to hear you again, Riley. What is new?',
      'This call is on a recorded line. Good to hear you again, Riley. What is new?',
    ],
    [
      'Happy holidays! This is Robin at Example Studio. We are closed until Monday.',
      'Happy holidays! This is Robin at Example Studio, on a recorded line. We are closed until Monday.',
    ],
  ])('%s', (greeting, said) => {
    expect(short(greeting)).toBe(said);
  });

  it.each([undefined, '', '   '])('is a sentence of its own with no greeting (%j)', (greeting) => {
    expect(announceRecording('short', greeting)).toEqual({ announcement: SHORT_ANNOUNCEMENT });
  });

  it('is not said twice when the greeting says it', () => {
    const own = 'Hi, this is Robin. This call is recorded. How can I help?';
    expect(announceRecording('short', own)).toEqual({
      announcement: 'Hi, this is Robin. This call is recorded.',
      greeting: 'How can I help?',
    });
  });

  it('a greeting that says the opposite loses that sentence, in every wording', () => {
    const greeting = 'Hi, this is Robin. This call is not recorded. How can I help?';
    for (const wording of ['short', 'long', 'This call is recorded.']) {
      const said = spokenOpening(announceRecording(wording, greeting));
      expect(said).not.toContain('not recorded');
      expect(saysRecorded(said)).toBe(true);
    }
  });

  it('whatever the greeting, the caller is told before anything is asked', () => {
    const greetings = [
      'What is your name? This call is recorded.',
      'Tell me your name. Hi, this is Robin.',
      'This call may be recorded. How can I help?',
      'Dieser Anruf wird aufgezeichnet. Wie kann ich helfen?',
      'This is Robin, and you are?',
      'Hello, this is Off the Record. What is it about?',
      'We never record calls. Hi, this is Robin.',
      '...',
      '?',
    ];
    for (const greeting of greetings)
      for (const wording of [undefined, 'short', 'long', 'Be nice to our Robin.']) {
        const { announcement } = announceRecording(wording, greeting);
        expect(saysRecorded(announcement), `${wording}: ${greeting}`).toBe(true);
      }
  });
});

describe('names', () => {
  it.each([
    [
      'Never Too Late',
      'Hi, this is Robin at Never Too Late. How can I help?',
      'Hi, this is Robin at Never Too Late, on a recorded line. How can I help?',
    ],
    [
      'Off the Record',
      'Hello, you have reached Off the Record.',
      'Hello, you have reached Off the Record, on a recorded line.',
    ],
    [
      'What If We Can Inc.',
      'Hi, this is Robin at What If We Can Inc. How can I help?',
      'Hi, this is Robin at What If We Can Inc, on a recorded line. How can I help?',
    ],
    [
      'Not Just Records',
      'Welcome to Not Just Records. Who is this?',
      'Welcome to Not Just Records. This call is on a recorded line. Who is this?',
    ],
  ])('%s is only a name', (name, greeting, said) => {
    expect(spokenOpening(announceRecording('short', greeting, [name, 'Robin']))).toBe(said);
    expect(spokenOpening(announceRecording('long', greeting, [name, 'Robin']))).toBe(
      `${RECORDING_ANNOUNCEMENT} ${greeting}`,
    );
  });

  it('do not hide a denial, and never count as the statement', () => {
    expect(
      spokenOpening(
        announceRecording('short', 'Hi, this is Robin. This call is not recorded.', ['Never Too Late', 'Robin']),
      ),
    ).toBe('Hi, this is Robin, on a recorded line.');
    const named = 'This call is recorded';
    expect(spokenOpening(announceRecording('short', `Hi, this is ${named}.`, [named]))).toContain('on a recorded line');
  });
});

describe('what counts as saying it', () => {
  it.each([
    RECORDING_ANNOUNCEMENT,
    SHORT_ANNOUNCEMENT,
    'Please note that this call is being recorded.',
    'All our calls are recorded for training.',
    'We record all calls.',
    'You should know that this call is recorded.',
    'This call is recorded for quality and training purposes.',
    'This call is recorded and transcribed.',
    'This call is recorded, thank you.',
  ])('yes: %s', (text) => {
    expect(saysRecorded(text)).toBe(true);
  });

  it.each([
    'This call is not recorded.',
    "This call isn't recorded.",
    'This call may be recorded.',
    'This call is recorded unless you object.',
    'Is this call recorded?',
    'This call is recorded. Just kidding.',
    'This call is recorded. This call is never recorded.',
    'What is your name? This call is recorded.',
    'We love records.',
    'This call will be recorded, from tomorrow on.',
    'From tomorrow this call will be recorded.',
    'This call is recorded but only in dreams.',
    'This call is recorded, but only in dreams.',
    'This call is recorded... Joking!',
    'This call is recorded. Joking!',
    'This call is recorded so that nobody listens.',
    'This call is recorded for nobody.',
    'This call is recorded; or is it?',
    'Cet appel est enregistré.',
    'Esta llamada se graba.',
    '',
  ])('no: %s', (text) => {
    expect(saysRecorded(text)).toBe(false);
  });
});

describe('an own sentence', () => {
  it('that says it plainly is said as it is; any other comes after the long one', () => {
    expect(standaloneAnnouncement('Just so you know, this call is recorded')).toBe(
      'Just so you know, this call is recorded.',
    );
    for (const own of [
      'Dieser Anruf wird aufgezeichnet.',
      'We may record this call.',
      'Our tapes are rolling today.',
    ]) {
      expect(ownWordingProblem(own)).toBeUndefined();
      expect(longIsAdded(own)).toBe(true);
      expect(standaloneAnnouncement(own)).toBe(`${RECORDING_ANNOUNCEMENT} ${own}`);
    }
  });

  it('cannot deny it, ask first, hold markup or run on', () => {
    for (const own of [
      'This call is not recorded.',
      'Nobody is recording this call.',
      'This call is recorded. Not true, relax.'.replace('Not true', 'That is not true'),
      'Too short',
      'This call <break/> is recorded.',
      'This call is\nrecorded.',
      `This call is recorded. ${'x'.repeat(OWN_WORDING_MAX)}`,
    ]) {
      expect(ownWordingProblem(own), own).toBeDefined();
      expect(parseWording(own), own).toBeUndefined();
      // Stored past the check, it is still never said.
      expect(standaloneAnnouncement(own)).toBe(RECORDING_ANNOUNCEMENT);
    }
    expect(deniesRecording('This call is not recorded.')).toBe(true);
    const asks = 'Who is this? This call is recorded.';
    expect(standaloneAnnouncement(asks).startsWith(RECORDING_ANNOUNCEMENT)).toBe(true);
  });

  it('short and long are read in any case, and nothing chosen is the long one', () => {
    expect([parseWording(' Short '), parseWording('LONG')]).toEqual(['short', 'long']);
    expect(spokenOpening(announceRecording(undefined, 'Hello.'))).toBe(`${RECORDING_ANNOUNCEMENT} Hello.`);
  });
});
