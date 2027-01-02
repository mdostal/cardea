// How each protected meeting setting is changed (j3-meetings-ui, D41): by a person at the terminal, never
// from the browser, not even as a request. `test/contract/meetings.test.ts` compares the keys with the
// server's own list (`apps/receptionist/src/settings/protected.ts`).

export const JOINERS = 'meetings.joiners';
const TRUSTED = 'meetings.trusted_organisers';
const INTRO_LINKS = 'meetings.networking.intro_links';
/** A list `settings show` prints under one name; its commands add to it or remove from it. */
const LISTS = new Set([TRUSTED, INTRO_LINKS]);

/** The protected keys, as `settings.show` names them, with what stands for the new value. */
const PROTECTED: Readonly<Record<string, string>> = {
  'meetings.auto_join': 'trusted_organisers|anyone|off',
  [TRUSTED]: '<address>',
  'meetings.select': 'attendee|every_event',
  'meetings.invite_address': '<address>',
  'meetings.record_audio': 'true|false',
  'meetings.dial_in.allowed': 'true|false',
  'meetings.dial_in.notes': 'true|false',
  'meetings.dial_in.allowed_countries': '<country codes>',
  'meetings.order': 'dial_in,browser,hosted',
  'meetings.orders.google_meet': 'browser,dial_in,hosted,afterwards',
  'meetings.orders.zoom': 'dial_in,hosted,this_computer,afterwards',
  'meetings.orders.teams': 'dial_in,browser,hosted,this_computer,afterwards',
  'meetings.orders.webex': 'dial_in,hosted,this_computer',
  'meetings.notes_services': 'google_meet,zoom,teams,webex',
  'meetings.max_minutes': '<minutes>',
  'meetings.guest_wait_minutes': '<minutes or booked_end>',
  'meetings.max_joins_per_day': '<number>',
  'meetings.max_concurrent_meetings': '<number>',
  'meetings.hearing': '<listening method>',
  'meetings.opening_line': '<line>',
  'meetings.display_name': '<name>',
  'meetings.ai_clients_may_join': 'true|false',
  'meetings.tools': '<comma-separated tool permissions or default>',
  'meetings.stance': 'auto|host|meeting|screen|notes',
  'meetings.answer_to_name': 'true|false',
  'meetings.with_operator': 'polite|listen|take_part',
  'meetings.say_title': 'true|false',
  'meetings.when_not_ready': 'join|hold',
  'meetings.few_entries_ok': 'true|false',
  'meetings.greet_arrivals': 'true|false',
  'meetings.wait_for_people': 'true|false',
  'meetings.room_picture': 'off|ask',
  'meetings.networking.intro_text': '<intro>',
  [INTRO_LINKS]: '<https link>',
  'meetings.networking.intro_post': 'ask|auto',
  'meetings.networking.chat_invites': 'true|false',
  'meetings.companion.announcement': '<line>',
  'meetings.companion.not_person_line': '<line>',
  'meetings.companion.room_voice': 'off|ask|auto',
  'meetings.companion.ask_about': 'own_line|word_for_word',
  'meetings.companion.sit_in': 'switched_on|every_attended',
  'meetings.companion.private_note': 'full_note|link_only',
  'meetings.companion.notes_per_call': '0-12',
  'meetings.companion.note_gap_seconds': '30-600',
  'meetings.companion.spend_cents': '5-200',
  'meetings.companion.room_lines_per_call': '0-4',
  'meetings.companion.room_line_gap_minutes': '2-30',
  'meetings.companion.room_pause_seconds': '1-5',
  'meetings.companion.capture_feed': 'true|false',
  'meetings.companion.phone_calls': 'true|false',
  'meetings.companion.role_max_notes': '0-12|default',
  'meetings.companion.role_gap_seconds': '30-600|default',
  'meetings.companion.role_spend_cents': '5-200|default',
};

/** True for a meeting setting that only a person at the terminal changes; a list of joiners is one too. */
export const isTerminalOnly = (setting: string): boolean => Object.hasOwn(PROTECTED, setting) || setting === JOINERS;

/** The commands that change `setting` of `slug`, to be typed at the terminal. */
export function terminalCommands(slug: string, setting: string): string[] {
  if (setting === JOINERS) return [`cardea meetings joiners add ${slug} <adapter>`];
  const keys = LISTS.has(setting) ? [`${setting}.add`, `${setting}.remove`] : [setting];
  return keys.map((key) => `cardea settings set ${slug} ${key} "${PROTECTED[setting]}"`);
}
