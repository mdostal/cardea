// PANT-3754: nobody in a meeting called. The goodbye a meeting falls back on, the closing lines it says and the
// model's own thanks never speak of calling; a phone call keeps its "Thank you for calling".
import { describe, expect, it } from 'vitest';
import { hostScriptedLines } from '../../src/channels/host.js';
import { NEVER_SILENT_LINES } from '../../src/contracts/never-silent.js';
import { MEETING_FAREWELL_LINE, meetingClosingLine, withoutCalling } from '../../src/meetings/behaviour/lines.js';
import { DEFAULT_CLOSING_LINES } from '../../src/screening/config.js';

const CALLING = /\bcall(?:ing|ers?)\b/i;

describe('a meeting goodbye', () => {
  it('thanks for the time, and the phone keeps its own', () => {
    expect(MEETING_FAREWELL_LINE).not.toMatch(CALLING);
    expect(NEVER_SILENT_LINES.farewell).toMatch(/calling/);
    for (const line of Object.values(DEFAULT_CLOSING_LINES)) expect(line).not.toMatch(CALLING);
  });

  it('says a closing line that speaks of calling as the usual one instead', () => {
    const instead = DEFAULT_CLOSING_LINES.messageTaken;
    expect(meetingClosingLine('Thanks for calling, I will pass it on.', instead)).toBe(instead);
    expect(meetingClosingLine('I will tell our callers.', instead)).toBe(instead);
    expect(meetingClosingLine('Noted. I will pass it on.', instead)).toBe('Noted. I will pass it on.');
  });

  it('turns the model thanking for a call into thanks for the time', () => {
    expect(withoutCalling('Thank you for calling. Goodbye.')).toBe('Thank you for your time. Goodbye.');
    expect(withoutCalling('Thanks so much for calling!')).toBe('Thanks so much for your time!');
    expect(withoutCalling('I will call the team.')).toBe('I will call the team.');
  });

  it('is the empty close of a meeting conversation, never of a call', () => {
    const config = { receptionistName: 'Example Studio', closingLines: DEFAULT_CLOSING_LINES } as never;
    expect(hostScriptedLines(config).emptyClose?.end).toBe(NEVER_SILENT_LINES.farewell);
    expect(hostScriptedLines(config, MEETING_FAREWELL_LINE).emptyClose?.end).toBe(MEETING_FAREWELL_LINE);
  });
});
