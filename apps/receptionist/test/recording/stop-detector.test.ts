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

describe('S1.112 stop detector', () => {
  it('stop phrases only', () => {
    for (const said of STOP) expect(detectStopRequest(said), said).toBe(true);
    for (const said of NOT_STOP) expect(detectStopRequest(said), said).toBe(false);

    // Deterministic: the same text gives the same answer every time.
    for (let i = 0; i < 3; i += 1) expect(detectStopRequest('please stop recording')).toBe(true);
    // Bounded: only the start of a very long turn is read, and anything that is not text is not a request.
    expect(detectStopRequest(`${'la '.repeat(STOP_DETECTOR_MAX_CHARS)}stop recording`)).toBe(false);
    expect(detectStopRequest(undefined as unknown as string)).toBe(false);
  });
});
