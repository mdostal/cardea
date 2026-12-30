// What the service says about its bot, as the meeting-join contract says it (J3.105). The service asks
// not to treat its codes as a closed list: one that is not known here never becomes a reason of its own.
import { z } from 'zod';
import type { JoinResult, MeetingEnd } from '../../../contracts/index.js';

const BotSchema = z.object({
  status_changes: z.array(z.object({ code: z.string(), sub_code: z.string().nullish() })),
});

/** Where the bot is. `over` carries the service's own sub-code, for the two functions below and nothing else. */
export type BotState =
  { at: 'coming' | 'waiting' | 'inside' | 'unheard' } | { at: 'over'; fatal: boolean; sub: string };

/** Reads the bot as the service describes it; undefined when that is no description of a bot. */
export function botState(bot: unknown): BotState | undefined {
  const parsed = BotSchema.safeParse(bot);
  if (!parsed.success) return undefined;
  const changes = parsed.data.status_changes;
  const over = changes.filter(({ code }) => ['call_ended', 'fatal', 'done'].includes(code));
  if (over.length > 0) {
    const sub = over.find(({ sub_code }) => sub_code)?.sub_code ?? '';
    return { at: 'over', fatal: over.some(({ code }) => code === 'fatal'), sub };
  }
  const had = (code: string) => changes.some((change) => change.code === code);
  // Only a bot that records hears and speaks; Zoom asks the host for that.
  if (had('in_call_recording')) return { at: 'inside' };
  if (had('recording_permission_denied')) return { at: 'unheard' };
  return { at: changes.at(-1)?.code === 'in_waiting_room' ? 'waiting' : 'coming' };
}

const NOT_ADMITTED = new Set([
  'bot_kicked_from_waiting_room',
  'bot_kicked_from_call',
  // The host was asked to let it record, and did not.
  'timeout_exceeded_recording_permission_denied',
]);
const WAITED_OUT = new Set(['timeout_exceeded_waiting_room', 'call_ended_by_platform_waiting_room_timeout']);
const BAD_TARGET = new Set([
  'meeting_not_found',
  'meeting_link_invalid',
  'meeting_link_expired',
  'meeting_password_incorrect',
  'meeting_ended',
]);

/** What a join settles with when the bot never came to hear the meeting. */
export function notJoined(sub: string): JoinResult {
  if (NOT_ADMITTED.has(sub)) return { state: 'refused', reason: 'not_admitted' };
  if (WAITED_OUT.has(sub)) return { state: 'refused', reason: 'waited_out' };
  if (sub === 'meeting_locked') return { state: 'refused', reason: 'locked' };
  if (/sign_in|login_required|anonymous_join_not_allowed|requires_registration/.test(sub)) {
    return { state: 'refused', reason: 'sign_in_required' };
  }
  if (BAD_TARGET.has(sub)) return { state: 'failed', reason: 'bad_target' };
  return { state: 'failed', reason: 'provider_error' };
}

/** Why the bot is out of a meeting it was in. */
export function meetingEnd({ fatal, sub }: { fatal: boolean; sub: string }): MeetingEnd {
  if (sub === 'bot_kicked_from_call') return 'removed';
  return fatal ? 'lost' : 'ended';
}
