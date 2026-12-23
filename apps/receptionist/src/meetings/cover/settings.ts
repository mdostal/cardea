// Cover for me (s19): what one meeting does when the operator is late, from its role's settings and the
// meeting's own override. Pure: no store, no clock.
import type { CoverMode, MeetingSettings } from '../../settings/schema.js';
import type { MeetingCoverOverride } from './store.js';

/** Where a value comes from: the role's `meetings.cover` settings, or this meeting's own. */
export type CoverSource = 'role' | 'meeting';

export interface EffectiveCover {
  mode: CoverMode;
  mode_from: CoverSource;
  after_minutes: number;
  after_minutes_from: CoverSource;
}

/** The mode and N a meeting runs with. A meeting can only ask for cover where its role allows it. */
export function effectiveCover(role: MeetingSettings['cover'], override: MeetingCoverOverride): EffectiveCover {
  const mode = role.mode === 'cover' ? (override.mode ?? role.mode) : 'notes';
  return {
    mode,
    mode_from: override.mode !== undefined && override.mode === mode ? 'meeting' : 'role',
    after_minutes: override.after_minutes ?? role.after_minutes,
    after_minutes_from: override.after_minutes === undefined ? 'role' : 'meeting',
  };
}

/** Why a meeting cannot be set to `override`, or undefined. Notes is always allowed (decision 1(a)). */
export function coverRefusal(role: MeetingSettings['cover'], override: MeetingCoverOverride): string | undefined {
  if (override.mode === 'cover' && role.mode !== 'cover') {
    return 'This role only takes notes when you are late; turn cover on for the role first (meetings.cover.mode cover, approved in the terminal).';
  }
  return undefined;
}
