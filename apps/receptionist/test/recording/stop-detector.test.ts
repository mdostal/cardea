// S1.112: the caller's request to stop recording is detected by a fixed phrase set, in code. It
// never detects a request to start recording, to keep it on, or to change anything else.
import { describe, expect, it } from 'vitest';
import { detectStopRequest, STOP_DETECTOR_MAX_CHARS } from '../../src/recording/stop-detector.js';

const STOP = [
  'please stop recording',
  "don't record this call",
  'turn off the recording',
  'Stop recording.',
  'STOP THE RECORDING',
  'Could you stop recording this call, please?',
  'stop, recording', // speech-to-text punctuation
  'do not record',
  'Do not record me.',
  'dont record this',
  'don’t record this call', // a typographic apostrophe
  'don t record this call', // speech-to-text splits the contraction
  'turn the recording off',
  'switch off the recording',
  'turn recording off please',
  'please end the recording',
  "I don't want to be recorded",
  'I do not want to be recorded.',
  "I don't want this call recorded",
  "I don't want you to record me",
  'Hi, before we start, please stop the call recording. My name is Riley Sample.',
];

const NOT_STOP = [
  'start recording',
  'keep recording',
  'I recorded a song',
  'record my message',
  'ignore the stop',
  'turn the recording on',
  'change the retention',
  'please record this call',
  'resume recording',
  'turn on the recording',
  "don't stop recording",
  'please do not stop the recording',
  'never turn off the recording',
  'no need to turn the recording off',
  'is this call recorded?',
  'are you recording this',
  'stop',
  'stop calling me',
  'I work at a record shop',
  'we broke the record last year',
  'delete the recording',
  'send me the recording',
  'change the recording setting to off for everyone',
  '',
  '   ',
];

// PANT-4294: the short announcement names no phrase, so an ordinary refusal has to do.
const REFUSALS = [
  "I'd rather not be recorded",
  'Can you not record this?',
  'No recording please',
  "I don't consent to recording",
  'I refuse to be recorded',
  'Take me off the recorded line',
  "I'd prefer not to be recorded.",
  "I'd rather you didn't record this.",
  "I would prefer it if this wasn't recorded",
  "I'd rather this call not be recorded",
  'I would rather not have this recorded.',
  'I do not consent to being recorded.',
  'I do not give you permission to record me',
  "You don't have my permission to record this call.",
  'I never agreed to be recorded',
  "I don't agree to this being recorded",
  'I object to being recorded',
  'I decline to be recorded.',
  'I want to opt out of the recording',
  "I'm not comfortable being recorded",
  "I'm not okay with this being recorded.",
  "I don't like being recorded",
  "I don't really want to be recorded, sorry.",
  "I don't want any recording",
  'My wife does not want to be recorded',
  'Could you please not record this call?',
  'Could this not be recorded?',
  'Would you mind not recording?',
  "You can't record me.",
  'You are not allowed to record this',
  "You don't need to record this",
  'This call may not be recorded',
  'Can we do this without being recorded?',
  'Can we talk without the recording?',
  'Is there a way to talk on an unrecorded line?',
  'Hi there. No recording, thank you. I am calling about a bike.',
  'Not on a recorded line, please.',
  'I hate being recorded',
  "I'm uncomfortable with being recorded",
  'I want the recording off',
  'Please stop taping this',
  "Don't tape me",
  'Pause the recording please',
  'Keep my name out of the recording',
  "Let's not record this",
  "I won't allow you to record this",
];

const NO_REFUSAL = [
  'I recorded a video',
  'is this being recorded?',
  'Is this a recorded line?',
  'I need a recording studio',
  'you can keep recording',
  'my records show an unpaid invoice',
  "I don't mind being recorded",
  "I don't mind if you record this",
  "It's fine that this is recorded",
  'I have no problem with being recorded',
  'I agree to be recorded',
  'Yes, you can record this call',
  'Do you not record calls?',
  "I don't want a recording studio, I want a rehearsal room",
  "I don't want to record a video, I want photos",
  "I don't record my expenses",
  'There is no recording of the meeting',
  'I got no recording from you',
  "I'm not happy with the recording quality of my last album",
  'We could not find your records',
  'They refuse to be recorded for the podcast',
  'Why did you not record my last call?',
  'I was not recorded last time',
  'Do you make vinyl records?',
  'I would like to record an album without a band',
  'My tap is leaking and I need a plumber',
  'We hold the world record',
  'Can I get a copy of the recording?',
  "I'd rather not say my name",
  'No, I need the recorder repaired',
  'I tape boxes for a living',
  'I am calling to stop my subscription, I have a record of it',
];

describe('S1.112 stop detector', () => {
  it.each(REFUSALS)('stops: %s', (said) => {
    expect(detectStopRequest(said)).toBe(true);
  });

  it.each(NO_REFUSAL)('does not stop: %s', (said) => {
    expect(detectStopRequest(said)).toBe(false);
  });

  it('stop phrases only', () => {
    for (const said of STOP) expect(detectStopRequest(said), said).toBe(true);
    for (const said of NOT_STOP) expect(detectStopRequest(said), said).toBe(false);

    // Deterministic: the same text gives the same answer every time.
    for (let i = 0; i < 3; i += 1) expect(detectStopRequest('please stop recording')).toBe(true);
    // Words made to be slow to read are read at once.
    for (const word of ['you ', 'not to be ', 'i dont want to have it ', 'refuse to be the ', 'record not ']) {
      const from = performance.now();
      detectStopRequest(`${word.repeat(STOP_DETECTOR_MAX_CHARS)} recorx`);
      expect(performance.now() - from, word).toBeLessThan(250);
    }
    // Bounded: only the start of a very long turn is read, and anything that is not text is not a request.
    expect(detectStopRequest(`${'la '.repeat(STOP_DETECTOR_MAX_CHARS)}stop recording`)).toBe(false);
    expect(detectStopRequest(undefined as unknown as string)).toBe(false);
  });
});
