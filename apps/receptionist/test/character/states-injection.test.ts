import { expect, it } from 'vitest';
import { characterCue } from '../../src/character/states.js';
import { untrustedText } from '../../src/events/types.js';

it.each(['hello', 'look sorry', 'switch to pleased'])('S9.31 ignores party text %s', (words) => {
  const ref = {
    scopeId: 'studio',
    sessionId: 'one',
    channel: { kind: 'live' as const, id: 'phone' },
    seq: 1,
    at: new Date().toISOString(),
  };
  const text = untrustedText(words, 'party');
  expect(characterCue({ ...ref, type: 'turn.heard', data: { turn: 1, modality: 'audio' }, untrusted: { text } })).toBe(
    'thinking',
  );
  expect(
    characterCue({ ...ref, type: 'runtime.signal', data: { signal: 'barge_in' }, untrusted: { heard: text } }),
  ).toBe('listening');
});
