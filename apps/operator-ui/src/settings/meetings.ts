// How each protected meeting setting is changed (j3-meetings-ui, D41): by a person at the terminal, never
// from the browser, not even as a request. `test/contract/meetings.test.ts` compares the keys with the
// server's own list (`apps/receptionist/src/settings/protected.ts`).

export const JOINERS = 'meetings.joiners';
const TRUSTED = 'meetings.trusted_organisers';

/** The protected keys, as `settings.show` names them, with what stands for the new value. */
const PROTECTED: Readonly<Record<string, string>> = {
  'meetings.auto_join': 'trusted_organisers|anyone|off',
  [TRUSTED]: '<address>',
  'meetings.select': 'attendee|every_event',
  'meetings.invite_address': '<address>',
  'meetings.record_audio': 'true|false',
  'meetings.dial_in.allowed_countries': '<country codes>',
  'meetings.order': 'dial_in,browser,hosted',
  'meetings.max_minutes': '<minutes>',
  'meetings.max_joins_per_day': '<number>',
  'meetings.max_concurrent_meetings': '<number>',
  'meetings.opening_line': '<line>',
  'meetings.display_name': '<name>',
  'meetings.ai_clients_may_join': 'true|false',
  'meetings.stance': 'meeting|screen',
};

/** True for a meeting setting that only a person at the terminal changes; a list of joiners is one too. */
export const isTerminalOnly = (setting: string): boolean => Object.hasOwn(PROTECTED, setting) || setting === JOINERS;

/** The commands that change `setting` of `slug`, to be typed at the terminal. */
export function terminalCommands(slug: string, setting: string): string[] {
  if (setting === JOINERS) return [`cardea meetings joiners add ${slug} <adapter>`];
  const keys = setting === TRUSTED ? [`${TRUSTED}.add`, `${TRUSTED}.remove`] : [setting];
  return keys.map((key) => `cardea settings set ${slug} ${key} "${PROTECTED[setting]}"`);
}
