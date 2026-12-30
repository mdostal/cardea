// The one-line fix for each join failure whose cause Cardea knows (PANT-3268). `meetings list`,
// `meetings show` and the live view show it next to the reason; the operator UI keeps the same
// words in apps/operator-ui/src/meetings/text.ts, and a contract test holds the two together.
import type { JoinFailure, JoinRefusal } from '../contracts/meeting.js';

type KnownCause =
  | Exclude<JoinFailure, 'unreachable' | 'bad_target' | 'provider_error'>
  | Extract<JoinRefusal, 'not_admitted' | 'waited_out' | 'locked'>;

/** The fixes in fixed words; `<slug>` stands for the receptionist. */
export const JOIN_FIXES: Readonly<Record<KnownCause, string>> = Object.freeze({
  chrome_missing:
    'Run cardea setup chrome, or put google-chrome-stable on the PATH of the shell that starts Cardea, then restart it.',
  no_display: 'Set display to auto and install Xvfb or gamescope, then run cardea doctor.',
  profile_in_use: "Close the other Chrome window open on the receptionist's profile, then try again.",
  no_voice: 'Choose a voice for the receptionist: run cardea settings wizard <slug> tts.',
  already_there:
    'Only one of yours is ever in a meeting. End the recording of it on this computer, or take the other receptionist or the other Cardea out, to let this one in.',
  kept_out:
    'Somebody said no to another entry for this meeting, so nothing goes in by itself. If they agree now, send the receptionist there by hand.',
  not_admitted:
    'Only the organiser can let it in. It goes under its own name and does not try again. Ask them to let it in, then send the receptionist there by hand.',
  waited_out:
    'Only the organiser can let it in, and nobody did in time. Ask them to look for it at the door, then send the receptionist there by hand.',
  locked: 'The organiser has to unlock the meeting. Then send the receptionist there by hand.',
  not_checked: 'Send the receptionist to this meeting by hand. If that fails too, restart Cardea.',
  no_line_free:
    'Send the receptionist to this meeting again and allow it the last call, or raise how many calls the phone account may hold.',
});

/** The fix for a meeting's reason, with the receptionist filled in; null when the reason has none. */
export function joinFixOf(reason: string | null, slug: string): string | null {
  if (reason === null || !Object.hasOwn(JOIN_FIXES, reason)) return null;
  return JOIN_FIXES[reason as KnownCause].replace('<slug>', slug);
}
