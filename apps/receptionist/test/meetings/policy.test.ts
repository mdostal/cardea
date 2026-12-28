// J3.30: by default only a listed organiser's invitation is joined without the operator.
import { describe, expect, it } from 'vitest';
import { decide } from '../../src/meetings/policy.js';
import { type MeetingSettings, meetingsOf } from '../../src/settings/schema.js';
import { EMPTY_DAY, invitation, NOON, TRUSTED } from './store-rig.js';

const STRANGER = 'stranger@example.net';
const settings = (change: Partial<MeetingSettings> = {}): MeetingSettings => ({
  ...meetingsOf({}),
  auto_join: 'trusted_organisers',
  ...change,
});
const ask = (organiser: string | undefined, meetings: MeetingSettings) => {
  const { organiser: _trusted, ...rest } = invitation();
  return decide(organiser === undefined ? rest : { ...rest, organiser }, meetings, EMPTY_DAY, NOON);
};

describe('the join policy (J3.30)', () => {
  it('unknown organisers are held by default', () => {
    // Out of the box nobody is trusted.
    expect(ask(TRUSTED, settings())).toEqual({ act: 'hold', reason: 'unknown_organiser' });
    const trusted_organisers = [TRUSTED];
    expect(ask(TRUSTED, settings({ trusted_organisers }))).toEqual({ act: 'join', reason: 'trusted_organiser' });
    expect(ask(STRANGER, settings({ trusted_organisers }))).toEqual({ act: 'hold', reason: 'unknown_organiser' });
    expect(ask(undefined, settings({ trusted_organisers }))).toEqual({ act: 'hold', reason: 'unknown_organiser' });

    const off = settings({ trusted_organisers, auto_join: 'off' });
    expect([ask(TRUSTED, off), ask(STRANGER, off)]).toEqual([
      { act: 'hold', reason: 'auto_join_off' },
      { act: 'hold', reason: 'auto_join_off' },
    ]);
    const anyone = settings({ trusted_organisers, auto_join: 'anyone' });
    expect([ask(TRUSTED, anyone).act, ask(STRANGER, anyone).act]).toEqual(['join', 'join']);
  });
});
