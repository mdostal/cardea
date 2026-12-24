// PANT-3342: one meeting's override of the role's research settings, set with `meetings.research`.
import { describe, expect, it } from 'vitest';
import { readMeetingResearch } from '../../src/meetings/research.js';
import { DEFAULT_RESEARCH, researchFor, researchInCall } from '../../src/settings/research.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';

const person = { confirm: async () => true };

async function withMeeting(h: SettingsHome, id: string) {
  const file = await openReceptionistFile(h.home, slug('studio'));
  try {
    await file.store.run(
      `insert into meetings (id, event_uid, original_start, starts_at, ends_at, state, platform, way_in, origin, sequence, title, created_at, updated_at)
         values (?, ?, 'a', 'a', 'b', 'scheduled', 'unknown', 'none', 'invitation', 0, 'Studio catch-up', 'a', 'a')`,
      [id, id],
    );
  } finally {
    await file.close();
  }
}

async function stored(h: SettingsHome, id: string) {
  const file = await openReceptionistFile(h.home, slug('studio'));
  try {
    return await readMeetingResearch(file.store, id);
  } finally {
    await file.close();
  }
}

describe('a meeting overrides the research settings of its role (PANT-3342)', () => {
  it('stores the fields given, keeps the others, and clears back to the role', async () => {
    const h = await settingsHome();
    await withMeeting(h, 'meeting-1');
    expect(await stored(h, 'meeting-1')).toBeUndefined();

    // Lowering may be scripted with --yes.
    const lowered = await h.run(['meetings', 'research', 'studio', 'meeting-1', '--in-calls', 'off', '--yes']);
    expect(lowered.err).toBe('');
    expect(await stored(h, 'meeting-1')).toEqual({ in_calls: 'off' });

    // Raising needs the person at the terminal: --yes alone is not enough.
    const scripted = await h.run(['meetings', 'research', 'studio', 'meeting-1', '--depth', 'deep', '--yes']);
    expect(scripted.err).not.toBe('');
    expect(await stored(h, 'meeting-1')).toEqual({ in_calls: 'off' });
    const raised = await h.run(
      ['meetings', 'research', 'studio', 'meeting-1', '--depth', 'deep', '--drive', 'yes'],
      person,
    );
    expect(raised.err).toBe('');
    expect(await stored(h, 'meeting-1')).toEqual({ in_calls: 'off', depth: 'deep', drive: true });

    const missing = await h.run(['meetings', 'research', 'studio', 'meeting-2', '--in-calls', 'off', '--yes']);
    expect(missing.err).not.toBe('');

    const cleared = await h.run(['meetings', 'research', 'studio', 'meeting-1', '--clear'], person);
    expect(cleared.err).toBe('');
    expect(await stored(h, 'meeting-1')).toBeUndefined();
  });

  it('decides from the role, the override and whether the operator attends', () => {
    expect(researchInCall(DEFAULT_RESEARCH, false)).toBe(true);
    expect(researchInCall(DEFAULT_RESEARCH, true)).toBe(false);
    expect(researchInCall(researchFor(DEFAULT_RESEARCH, { in_calls: 'off' }), false)).toBe(false);
    expect(researchInCall(researchFor(DEFAULT_RESEARCH, { in_calls: 'always' }), true)).toBe(true);
  });
});
