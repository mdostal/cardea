// The protected settings (B5.24, B5.27): every key `settings set` accepts of the reserved recording
// and safety blocks, `notices.include_summary` and `identity.self_pairing` (channels plan 4.9) and the meeting keys that widen
// what an invitation can do, what it can cost or who hears the meeting (meetings plan 4.6), and `chattiness`, which
// changes the fixed rules text (PANT-2720), and the `persona.*` keys, whose text callers hear when they ask what
// the receptionist can do (PANT-3003). Only a person confirming at the CLI prompt changes one, whatever the
// value; no script, `--yes`, API or MCP call can. The `settings.set` operation asks for that
// confirmation and the settings service refuses a change made without it.

export type ProtectedBlock =
  | 'knowledge'
  | 'recording'
  | 'safety'
  | 'notices'
  | 'identity'
  | 'remembered'
  | 'calls'
  | 'meetings'
  | 'booking_settings'
  | 'sellers'
  | 'house_rules'
  | 'handover'
  | 'speech'
  | 'manner'
  | 'persona'
  | 'context_asks'
  | 'brain'
  | 'judge'
  | 'improve'
  | 'research';

const PROTECTED_SETTINGS: Readonly<Record<string, ProtectedBlock>> = Object.freeze({
  'recording.audio_default': 'recording',
  'recording.per_call_override': 'recording',
  'recording.announce': 'recording',
  'recording.wording': 'recording',
  'safety.rules_version': 'safety',
  'safety.operator_segments.add': 'safety',
  'safety.operator_segments.remove': 'safety',
  // Sends caller text to a chat provider (channels plan 4.3, 4.9).
  'notices.include_summary': 'notices',
  'notices.include_brief': 'notices',
  // Lets a person link their own chat account to their phone (channels plan 4.4).
  'identity.self_pairing': 'identity',
  // A number can be shared: whoever picks it up would hear what somebody else called about.
  'knowledge.levels': 'knowledge',
  'knowledge.elevation.passphrase': 'knowledge',
  'knowledge.elevation.internal_call': 'knowledge',
  'memory.mention_first': 'remembered',
  // The first words a caller hears (PANT-3609), like a meeting's own.
  'calls.opening_line': 'calls',
  // The answer to "are you a real person?" (PANT-3621).
  'calls.person_answer': 'calls',
  'meetings.auto_join': 'meetings',
  'meetings.trusted_organisers.add': 'meetings',
  'meetings.trusted_organisers.remove': 'meetings',
  'meetings.select': 'meetings',
  'meetings.invite_address': 'meetings',
  'meetings.record_audio': 'meetings',
  // Calling a meeting's phone number: it costs money and takes one of the account's calls (PANT-4256).
  'meetings.dial_in.allowed': 'meetings',
  'meetings.dial_in.notes': 'meetings',
  'meetings.dial_in.allowed_countries': 'meetings',
  'meetings.order': 'meetings',
  'meetings.orders.google_meet': 'meetings',
  'meetings.orders.zoom': 'meetings',
  'meetings.orders.teams': 'meetings',
  'meetings.orders.webex': 'meetings',
  'meetings.notes_services': 'meetings',
  'meetings.max_minutes': 'meetings',
  // A host waits this long for a late guest (PANT-4933): a longer stay in a meeting.
  'meetings.guest_wait_minutes': 'meetings',
  'meetings.max_joins_per_day': 'meetings',
  'meetings.max_concurrent_meetings': 'meetings',
  'meetings.hearing': 'meetings',
  'meetings.opening_line': 'meetings',
  'meetings.display_name': 'meetings',
  'meetings.ai_clients_may_join': 'meetings',
  // Picks which fixed rules text a meeting runs under, and `screen` gives the model its actions back (D41).
  'meetings.tools': 'meetings',
  'meetings.stance': 'meetings',
  'meetings.answer_to_name': 'meetings',
  // Whether it speaks in a meeting the operator is in themselves (PANT-4525).
  'meetings.with_operator': 'meetings',
  // Says this meeting's invitation title aloud in the opening (PANT-3003).
  'meetings.say_title': 'meetings',
  // Whether a receptionist that is not ready joins all the same, and what counts as ready (PANT-3284).
  'meetings.when_not_ready': 'meetings',
  'meetings.few_entries_ok': 'meetings',
  'meetings.greet_arrivals': 'meetings',
  'meetings.wait_for_people': 'meetings',
  // Shows the operator a picture of the meeting room (PANT-3375).
  'meetings.room_picture': 'meetings',
  // Networking mode's intro: operator text and links posted to a meeting chat, and whether it waits (PANT-2766).
  'meetings.networking.intro_text': 'meetings',
  'meetings.networking.intro_links.add': 'meetings',
  'meetings.networking.intro_links.remove': 'meetings',
  'meetings.networking.intro_post': 'meetings',
  'meetings.networking.chat_invites': 'meetings',
  // The internal assistant sitting in (s18-sit-in): what it says aloud, and who hears or receives what it hears.
  'meetings.companion.announcement': 'meetings',
  'meetings.companion.not_person_line': 'meetings',
  'meetings.companion.room_voice': 'meetings',
  'meetings.companion.ask_about': 'meetings',
  'meetings.companion.sit_in': 'meetings',
  'meetings.companion.private_note': 'meetings',
  'meetings.companion.notes_per_call': 'meetings',
  'meetings.companion.note_gap_seconds': 'meetings',
  'meetings.companion.spend_cents': 'meetings',
  'meetings.companion.room_lines_per_call': 'meetings',
  'meetings.companion.room_line_gap_minutes': 'meetings',
  'meetings.companion.room_pause_seconds': 'meetings',
  'meetings.companion.capture_feed': 'meetings',
  'meetings.companion.phone_calls': 'meetings',
  'meetings.companion.role_max_notes': 'meetings',
  'meetings.companion.role_gap_seconds': 'meetings',
  'meetings.companion.role_spend_cents': 'meetings',
  // What the call screen's model steps may spend in one call (s24-points, proposed D125 (4)).
  'screen.spend_cents': 'meetings',
  // Looks up every company host heard without a press: hosts leave the install (s24-research, proposed D125 (5)).
  'screen.lookup.auto': 'meetings',
  'booking.mode': 'booking_settings',
  'booking.hold_in_meetings': 'booking_settings',
  'booking.event_type': 'booking_settings',
  'booking.days_ahead': 'booking_settings',
  'booking.daily_limit': 'booking_settings',
  'booking.notice_hours': 'booking_settings',
  'booking.time_zone': 'booking_settings',
  // Books a meeting the operator set up without a second look, and sends its invitations (PANT-2718).
  'booking.create_mode': 'booking_settings',
  'booking.reschedule_mode': 'booking_settings',
  'sellers.signs.add': 'sellers',
  'sellers.signs.remove': 'sellers',
  'sellers.standing_offer': 'sellers',
  'sellers.keep_limit': 'sellers',
  'sellers.handling': 'sellers',
  // The operator's own rules (PANT-3530) that widen what a caller hears or gets, or what is sent on the
  // operator's behalf: prices beyond the knowledge, what sellers and partners are asked, an email that goes by
  // itself, a caller put through whatever they say. Blocking a caller, urgency and delivery are not protected.
  'house_rules.prices_from_knowledge': 'house_rules',
  'house_rules.ask_one_pager': 'house_rules',
  'house_rules.one_pager_auto_send': 'house_rules',
  'house_rules.partner_direction': 'house_rules',
  'house_rules.always_through.add': 'house_rules',
  // Who reaches the operator's phone, how long it rings and who is rung next (PANT-3738, D152).
  'handover.through': 'handover',
  'handover.ring_seconds': 'handover',
  'handover.unanswered': 'handover',
  'speech.pronunciations.set': 'speech',
  'speech.pronunciations.remove': 'speech',
  // Picks the small-talk line of the fixed rules text, so the rules hash changes (D41, PANT-2720).
  chattiness: 'manner',
  // What it offers, its fillers, its example tasks, department and purpose: operator text callers hear (PANT-3003).
  'persona.offers.add': 'persona',
  'persona.offers.remove': 'persona',
  'persona.fillers': 'persona',
  'persona.examples.add': 'persona',
  'persona.examples.remove': 'persona',
  'persona.department': 'persona',
  'persona.purpose': 'persona',
  // Who pays whom for a referral, one key per direction (PANT-3315): operator terms callers hear.
  'persona.referral.we_pay': 'persona',
  'persona.referral.they_pay': 'persona',
  'persona.playbook': 'persona',
  // Outside or inside: which knowledge levels the persona can read at all (PANT-3315, D58).
  'persona.audience': 'persona',
  // The operator's words a context-first ask is drafted from, the same as the standing offer (PANT-2946, G29).
  'context_asks.opening': 'context_asks',
  'context_asks.compensation': 'context_asks',
  'context_asks.scope': 'context_asks',
  'context_asks.role': 'context_asks',
  'context_asks.general': 'context_asks',
  'context_asks.async_video': 'context_asks',
  'context_asks.screener_call': 'context_asks',
  'context_asks.closing': 'context_asks',
  // Sends the conversation to a second model, with its own cost (PANT-2904): like choosing an adapter (D41).
  // The model that talks: another one hears the caller's words the same way, at another speed and cost (PANT-3629).
  'talk.model': 'brain',
  'brain.mode': 'brain',
  'brain.model': 'brain',
  // Sends finished calls to another model, with its own cost (PANT-3286): like choosing an adapter (D41).
  'judge.model': 'judge',
  // Lets the improvement loop change that setting on its own, below the bar (PANT-3316, D106): the person's standing
  // agreement, given at the terminal (D41).
  'improve.auto.examples': 'improve',
  'improve.auto.offer_wording': 'improve',
  'improve.auto.question_order': 'improve',
  'improve.auto.knowledge_drafts': 'improve',
  'improve.auto.style_notes': 'improve',
  // How far the loop may go on its own and what one run may spend (PR #460 review, finding 5): lowering the bar or
  // raising the budget widens what the person agreed to, so an API or MCP client only asks (D41).
  'improve.bar': 'improve',
  'improve.budget_cents': 'improve',
  // How much of a booking's public research reaches a call it hosts, and whether it may suggest work from it
  // (PANT-3342): raising one widens what a guest hears, so an API or MCP client only asks (D41).
  'research.in_calls': 'research',
  'research.depth': 'research',
  'research.drive': 'research',
});

/**
 * The one value of a protected meeting key that only makes it quieter in every meeting (PANT-4301): it goes straight
 * through, as the same choice for one meeting or calendar does (`meetings.stance`). Everything else waits.
 */
export const isQuieter = (key: string, value: string): boolean =>
  (key === 'meetings.stance' && value === 'notes') ||
  (key === 'meetings.answer_to_name' && value === 'false') ||
  (key === 'meetings.with_operator' && value === 'listen');

/** The protected block `key` changes, or undefined for any other key, settable or not. */
export const protectedBlockOf = (key: string): ProtectedBlock | undefined =>
  Object.hasOwn(PROTECTED_SETTINGS, key) ? PROTECTED_SETTINGS[key] : undefined;

/** True for a setting of how long stored data is kept: a change that deletes sooner needs a confirmation. */
export const isKeepPeriod = (key: string): boolean => key.startsWith('retention.') || key === 'meetings.keep_days';

const REPLIES_HOLD_CHANNEL = /^replies\.hold\.channel\.[a-z0-9][a-z0-9_-]*$/;

/** True for `replies.hold` or a per-channel `replies.hold.<channelId>` key. */
export const isRepliesHoldKey = (key: string): boolean => key === 'replies.hold' || REPLIES_HOLD_CHANNEL.test(key);

/** Turning `replies.hold` off widens what the receptionist sends on its own and needs a person in the terminal (D41). */
export const isRepliesHoldOff = (key: string, value: string): boolean => {
  if (!isRepliesHoldKey(key)) return false;
  const v = value.trim().toLowerCase();
  return v === 'off' || v === 'false';
};

/** The kinds of message that can wait for an approval in Human Review (PANT-3807). */
export const HUMAN_REVIEW_KINDS = ['reply', 'new_message'] as const;
export type HumanReviewKind = (typeof HUMAN_REVIEW_KINDS)[number];

/** True for a `human_review.<kind>` key. */
export const isHumanReviewKey = (key: string): boolean =>
  (HUMAN_REVIEW_KINDS as readonly string[]).some((kind) => key === `human_review.${kind}`);

/**
 * Turning `human_review.<kind>` off lets that kind go out without an approval in Human Review, so it needs a
 * person in the terminal (D41), like turning `replies.hold` off.
 */
export const isHumanReviewOff = (key: string, value: string): boolean => {
  if (!isHumanReviewKey(key)) return false;
  const v = value.trim().toLowerCase();
  return v === 'off' || v === 'false';
};

/**
 * Turning cover for me on (s19) lets the receptionist speak for the operator in a meeting they are late
 * to, so it needs a person in the terminal (D41). Going back to notes never does.
 */
export const isCoverOn = (key: string, value: string): boolean =>
  key === 'meetings.cover.mode' && value.trim().toLowerCase() === 'cover';

/**
 * Turning the room voice up (s18-speak-up, proposed D127): `ask` lets the assistant sitting in put lines to the
 * operator for a yes, `auto` lets it speak within the limits with no yes. Every change of the key is approved at the
 * terminal like the rest of the companion block; these are the two that say what they let it do.
 */
export const roomVoiceUp = (key: string, value: string): 'ask' | 'auto' | undefined => {
  if (key !== 'meetings.companion.room_voice') return undefined;
  const to = value.trim().toLowerCase();
  return to === 'ask' || to === 'auto' ? to : undefined;
};

/** Whether a change of "Take notes in my meetings" joins or keeps more than before: that waits for a person (PANT-4248). */
export const widensNotes = (
  before: { calendars: readonly string[]; perDay: number },
  next: { calendars: readonly string[]; perDay: number },
): boolean => next.perDay > before.perDay || next.calendars.some((id) => !before.calendars.includes(id));
