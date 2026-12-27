// The Meetings screen against the server: every state, reason and platform has its words, and the
// settings the browser leaves to the terminal are the ones the server protects.
import { describe, expect, it } from 'vitest';
import { MeetingPlatformSchema } from '../../../receptionist/src/contracts/meeting.ts';
import { MEETING_STATE_REASONS, MEETING_STATES } from '../../../receptionist/src/events/types.ts';
import { JOIN_FIXES } from '../../../receptionist/src/meetings/join-fixes.ts';
import { READY_PIECES } from '../../../receptionist/src/meetings/readiness.ts';
import { MEETING_STORE_STATES } from '../../../receptionist/src/meetings/store.ts';
import PROTECTED from '../../../receptionist/src/settings/protected.ts?raw';
import {
  FIX_COMMANDS,
  FIXES,
  fixCommand,
  fixText,
  PLATFORMS,
  READY_AT_A_TERMINAL,
  READY_PLACES,
  REASONS,
  reasonText,
  STATES,
  stateText,
} from '../../src/meetings/text';
import { isTerminalOnly, JOINERS, terminalCommands } from '../../src/settings/meetings';

describe('the words of the Meetings screen', () => {
  it('cover every code of the server, and no other', () => {
    expect(Object.keys(STATES).sort()).toEqual([...new Set([...MEETING_STORE_STATES, ...MEETING_STATES])].sort());
    expect(Object.keys(PLATFORMS).sort()).toEqual([...MeetingPlatformSchema.options].sort());
    expect(MEETING_STATE_REASONS.filter((reason) => !Object.hasOwn(REASONS, reason))).toEqual([]);
  });

  it("give every join failure Cardea knows the cause of the server's one-line fix", () => {
    // The causes are the server's; the words name the page, and the terminal keeps its own (PANT-3649).
    expect(Object.keys(FIXES).sort()).toEqual(Object.keys(JOIN_FIXES).sort());
    expect(Object.keys(FIX_COMMANDS).every((cause) => Object.hasOwn(FIXES, cause))).toBe(true);
    expect(Object.keys(READY_PLACES).sort()).toEqual([...READY_PIECES].sort());
    expect([...READY_AT_A_TERMINAL].every((piece) => Object.hasOwn(READY_PLACES, piece))).toBe(true);
    expect(fixText('no_voice', 'front-desk')).toBe(
      'Choose a voice for the receptionist: open Settings, then How it runs.',
    );
    for (const words of [...Object.values(FIXES), ...Object.values(READY_PLACES)]) {
      expect(words).not.toMatch(/\bcardea [a-z]/);
      expect(words).not.toMatch(/\brun\b|terminal\b/i);
    }
    expect(fixCommand('chrome_missing')).toBe('cardea setup chrome');
    expect(fixCommand('no_voice')).toBe('');
    expect([fixText('provider_error', 'front-desk'), fixText(null, 'front-desk')]).toEqual(['', '']);
  });

  it('read differently where the same reason means something else', () => {
    expect([reasonText('scheduled', 'operator'), reasonText('ended', 'operator')]).toEqual([
      'you let it in',
      'you had it leave',
    ]);
    expect(reasonText('held', null)).toBe('');
    // A code of a newer server is still words.
    expect(stateText('some_new_state')).not.toContain('_');
  });
});

describe('the meeting settings left to the terminal', () => {
  it('are the ones the server protects, and the joiners', () => {
    const keys = [...PROTECTED.matchAll(/^ {2}'(meetings\.[a-z_.]+)': 'meetings',$/gm)].map((match) => match[1] ?? '');
    expect(keys.length).toBeGreaterThan(5);
    // `settings show` prints a list under one name; its command adds to it or removes from it.
    const shown = [...new Set(keys.map((key) => key.replace(/\.(add|remove)$/, '')))];
    for (const name of shown) expect(isTerminalOnly(name), name).toBe(true);
    const named = [...shown, JOINERS].flatMap((name) => terminalCommands('front-desk', name));
    const set = named.flatMap((command) => /^cardea settings set front-desk (\S+) ".+"$/.exec(command)?.[1] ?? []);
    expect(set.sort()).toEqual(keys.sort());
    expect(named).toHaveLength(keys.length + 1);
    for (const open of ['meetings.listen', 'meetings.sync_minutes', 'meetings.max_minute', 'retention.days']) {
      expect(isTerminalOnly(open), open).toBe(false);
    }
  });
});
