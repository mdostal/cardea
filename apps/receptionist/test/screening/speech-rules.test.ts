// PANT-3017: a speech-to-speech session (Gemini Live) is set up with the same fixed rules as the text path,
// except the JSON answer rule, which a model that speaks for itself must never read aloud.
import { REALTIME_FUNCTION_NAMES } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { fixedRulesText, RULES_VERSION, SPEECH_RULES_SUFFIX, speechRulesText } from '../../src/screening/index.js';

const JSONISH = /one JSON object|"facts"|"action"|"say"|\{"type"/;

describe('the rules a Live session is set up with', () => {
  it('has no JSON answer rule and names the declared functions; the text path keeps its JSON rule', () => {
    const text = fixedRulesText(true);
    const speech = speechRulesText(text);
    expect(text).toContain('Answer every turn with one JSON object');
    expect(speech).not.toMatch(JSONISH);
    for (const name of ['note_answer', 'forward', 'take_message', 'end'])
      expect(REALTIME_FUNCTION_NAMES).toContain(name);
    expect(speech).toContain('Act only through the declared functions: note_answer');
    expect(speech).toContain('forward to put the caller through to a listed target id');
    expect(speech).toContain('take_message to take a message');
    expect(speech).toContain('end to end the call');
  });

  it('names no forward when there is no target, and select only with booking on', () => {
    const messageOnly = speechRulesText(fixedRulesText(false));
    expect(messageOnly).not.toMatch(JSONISH);
    expect(messageOnly).not.toContain('forward to');
    expect(messageOnly).not.toContain('select to');
    const booking = speechRulesText(
      fixedRulesText(true, RULES_VERSION, { whenUnknown: 'take_message', booking: true }),
    );
    expect(booking).not.toMatch(JSONISH);
    expect(booking).toContain('select to pick an offered time by its id');
    expect(booking).toContain('call select with its id at once');
  });

  it('marks its version so a stored text-path result is never taken for it, and keeps every other line', () => {
    const text = fixedRulesText(true);
    const speech = speechRulesText(text);
    expect(speech.split('\n')[0]).toBe(`Rules version: ${RULES_VERSION}${SPEECH_RULES_SUFFIX}`);
    expect(speech.split('\n')).toHaveLength(text.split('\n').length);
    const changed = text.split('\n').filter((line, i) => line !== speech.split('\n')[i]);
    // One line more: a live voice greets in its own language first (PANT-3640).
    const own = changed.filter((line) => !line.startsWith('Rules version') && !JSONISH.test(line));
    expect(own).toHaveLength(1);
    expect(own[0]).toMatch(/^Speak one language for the whole conversation/);
  });

  it('leaves a text with no JSON answer rule as it is', () => {
    expect(speechRulesText('Rules version: x\nBe kind.')).toBe('Rules version: x\nBe kind.');
  });
});
