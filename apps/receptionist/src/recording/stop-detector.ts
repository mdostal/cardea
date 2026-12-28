// The caller's request to stop recording (s1-recording-minimum, D42), detected by code. The model
// has no recording action, so this phrase set is the only way anything said on a call reaches the
// recording, and all it can do is stop it. Deterministic and conservative: English phrases with the
// usual speech-to-text spellings. It never detects a request to start recording, to keep it on or
// to change a setting; a phrase it misses leaves the recording running, which is why the
// announcement names the phrase to say.

/** Only this much of a turn is read. */
export const STOP_DETECTOR_MAX_CHARS = 2000;

const THING = '(?:(?:the|this|that|your|any|all)\\s+)?(?:(?:call|audio|voice|tape)\\s+)?record(?:ing|er|ings)?';
const NOT = '(?:do\\s+not|dont|don\\s+t|do\\s+n\\s+t|never|not|no\\s+need\\s+to|cannot|cant|can\\s+t|wont|won\\s+t)';

/** "stop recording", "end the recording", "stop recording this call". */
const STOP = new RegExp(`\\b(?:stop|end|cease|quit|halt)\\s+${THING}\\b`);
/** "turn off the recording", "switch the recording off", "turn recording off". */
const TURN_OFF = new RegExp(
  `\\b(?:turn|switch|shut)\\s+(?:off\\s+${THING}\\b|${THING}\\s+off\\b)|\\bdisable\\s+${THING}\\b`,
);
/** "don't record", "do not record this call", "please do not record me". */
const DO_NOT = /\b(?:do\s+not|dont|don\s+t|do\s+n\s+t)\s+record\b/;
/** "I don't want to be recorded", "I do not want this call recorded", "I don't want you to record me". */
const UNWANTED =
  /\bi\s+(?:do\s+not|dont|don\s+t|do\s+n\s+t)\s+(?:want|wish|consent|agree|like)\s+(?:to\s+be(?:ing)?\s+recorded|(?:this|the|my)\s+(?:call\s+|conversation\s+)?(?:to\s+be\s+|being\s+)?recorded|you\s+to\s+record|you\s+recording)\b/;
/** "don't stop recording", "no need to turn off the recording": the opposite request. */
const KEEP = new RegExp(
  `\\b${NOT}\\s+(?:please\\s+)?(?:(?:stop|end|cease|quit|halt|disable)\\s+${THING}|(?:turn|switch|shut)\\s+(?:off\\s+${THING}|${THING}\\s+off))\\b`,
);

/** Lower case, apostrophes dropped, everything that is not a letter or a digit turned into one space. */
function normalise(text: string): string {
  return text
    .slice(0, STOP_DETECTOR_MAX_CHARS)
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * True when the text asks for recording to stop. A turn that asks for both ("don't stop
 * recording") is not a stop request.
 */
export function detectStopRequest(text: string): boolean {
  if (typeof text !== 'string') return false;
  const said = normalise(text);
  if (said === '') return false;
  if (KEEP.test(said)) return false;
  return STOP.test(said) || TURN_OFF.test(said) || DO_NOT.test(said) || UNWANTED.test(said);
}
