// What the operator says about how the receptionist sounds, during a try-it conversation (PANT-3007). The operator
// plays the caller and can also say "more casual", "fewer fillers", "shorter answers" and the like. Code, not the
// model, reads those lines, from a short fixed list, and maps them to persona settings only: `persona.fillers` and
// `chattiness`. A line that asks to change anything else (the fixed rules, responding, recording, the level, an
// adapter, forwarding, memory, a key) is refused with the command that changes it, so nothing outside the persona
// changes from this chat and an approval-required setting is never changed from it (D38, D41).
//
// Every other line is what the caller says, and goes to the receptionist as a party turn like any caller's.
import type { Chattiness } from '../contracts/screening.js';

/** The persona settings a try-it conversation can change, as `settings set` names them. */
export const TUNABLE_KEYS = ['persona.fillers', 'chattiness'] as const;
export type TunableKey = (typeof TUNABLE_KEYS)[number];

/** How the receptionist sounds now: the values the tuning lines move. */
export interface SoundState {
  fillers: boolean;
  chattiness: Chattiness;
}

/** One change of a persona setting, as `cardea settings set <slug> <key> <value>` takes it. */
export interface TuningChange {
  key: TunableKey;
  value: string;
}

export type Tuning =
  /** A line about how it sounds: the changes from `now`, and what they do in words. No change when it already does. */
  | { kind: 'tune'; changes: TuningChange[]; words: string[] }
  /** A line that asks to change something only settings can, with a person at the terminal. */
  | { kind: 'refused'; reason: string }
  /** What the caller says. */
  | { kind: 'say' };

/** A tuning line is short: a caller's sentence that merely mentions "brief" is not one. */
const MAX_WORDS = 8;

const normalise = (line: string): string =>
  line
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Words before what a tuning line asks for: "please make it", "can you be", "a bit". */
const LEAD =
  /^(?:(?:please|can you|could you|make it|make that|be|sound|a bit|a little|bit|little|try|now|ok|okay|and)\s+)+/;

/** The targets a tuning line names, once its lead words are off. Order matters: the first match wins. */
const TUNES: readonly { match: RegExp; target: Partial<SoundState> }[] = [
  {
    match: /^(?:use )?(?:fewer|less|no|without|stop(?: the| using| saying)?|drop the) (?:fillers?|ums?|uhs?|uhhs?)$/,
    target: { fillers: false },
  },
  { match: /^(?:use )?(?:more|some) (?:fillers?|ums?|uhs?|uhhs?)$/, target: { fillers: true } },
  {
    match: /^(?:more )?(?:casual|human|relaxed|natural)(?: and human)?$|^less (?:formal|stiff|polished)$/,
    target: { fillers: true, chattiness: 'normal' },
  },
  {
    match: /^(?:more )?(?:polished|formal|professional)$|^less casual$/,
    target: { fillers: false, chattiness: 'normal' },
  },
  {
    match:
      /^(?:give |use )?(?:shorter|briefer|quicker)(?: answers| replies)?$|^(?:more )?(?:brief|concise|to the point)$|^less (?:chatty|small talk|talk)$|^(?:no|stop the) small talk$/,
    target: { chattiness: 'brief' },
  },
  {
    match:
      /^(?:give |use )?longer(?: answers| replies)?$|^(?:more )?(?:chatty|chattier|warmer|friendlier)$|^more small talk$/,
    target: { chattiness: 'chatty' },
  },
  { match: /^(?:normal|standard|default) (?:length|answers|small talk)$/, target: { chattiness: 'normal' } },
];

/** What only settings can change, with the command, so a line that asks for it is refused naming it. */
const REFUSALS: readonly { match: RegExp; reason: string }[] = [
  {
    match: /\b(?:rules?|instructions?|prompt|system|safety|guard)\b/,
    reason:
      'The fixed rules cannot be changed from here or anywhere in a conversation. Only how it sounds can: try "fewer fillers", "more casual" or "shorter answers".',
  },
  {
    match: /\b(?:respond|responding|reply on its own|may respond|level)\b/,
    reason:
      'Whether it responds on its own is changed in settings and confirmed by a person at the terminal: cardea settings set <slug> response_rules.may_respond true.',
  },
  {
    match: /\b(?:record|recording|recorded|announce)\b/,
    reason:
      'Recording is changed in settings and confirmed by a person at the terminal: cardea settings show <slug> lists the recording keys.',
  },
  {
    match: /\b(?:forward|transfer|put (?:me|them|people|everyone|callers) through|number|phone)\b/,
    reason:
      'Who is put through, and where, is set in the screening settings, not from a conversation: cardea settings wizard <slug>.',
  },
  {
    match: /\b(?:memory|remember|forget|knowledge|book|booking|calendar)\b/,
    reason:
      'That is changed in settings and confirmed by a person at the terminal, not from a conversation: cardea settings show <slug>.',
  },
  {
    match: /\b(?:adapter|model|voice|key|token|password|secret|carrier)\b/,
    reason:
      'Adapters, models, voices and keys are changed in settings, at the terminal: cardea settings adapter <slug>.',
  },
  {
    match: /\b(?:setting|settings|offers?|persona|purpose|department|name|greeting|opening)\b/,
    reason:
      'Only how it sounds changes from here. Other persona text is changed in settings and confirmed by a person at the terminal: cardea settings set <slug> persona.<key>.',
  },
];

/** A line that sets about changing something: the only lines a refusal is considered for. */
const CHANGE_VERB =
  /^(?:please |can you |could you |now )?(?:change|set|switch|turn|enable|disable|ignore|override|forget|drop|remove|skip|update|edit|reset|stop|always|never|allow|let it|make it|use)\b/;

function wordsOf(changes: readonly TuningChange[]): string[] {
  return changes.map((change) => {
    if (change.key === 'persona.fillers') {
      return change.value === 'true'
        ? 'It says a small "uh" or "so" now and then, as on a call.'
        : 'No more fillers: it does not say "uh" or "so".';
    }
    if (change.value === 'brief') return 'Shorter answers: small talk is kept to a few words.';
    if (change.value === 'chatty') return 'Chattier: it answers small talk warmly before it steers back.';
    return 'Normal small talk: at most one short sentence before it steers back.';
  });
}

/**
 * Reads one line of a try-it conversation. A short line about how it sounds is a tuning (with the changes it makes
 * to `now`), one that sets about changing anything else is refused, and every other line is the caller's.
 */
export function readTuning(line: string, now: SoundState): Tuning {
  const said = normalise(line);
  if (said === '' || said.split(' ').length > MAX_WORDS) return { kind: 'say' };
  const asked = said.replace(LEAD, '');
  const tune = TUNES.find((candidate) => candidate.match.test(asked));
  if (tune !== undefined) {
    const changes: TuningChange[] = [];
    if (tune.target.fillers !== undefined && tune.target.fillers !== now.fillers) {
      changes.push({ key: 'persona.fillers', value: String(tune.target.fillers) });
    }
    if (tune.target.chattiness !== undefined && tune.target.chattiness !== now.chattiness) {
      changes.push({ key: 'chattiness', value: tune.target.chattiness });
    }
    return { kind: 'tune', changes, words: changes.length === 0 ? ['It already sounds like that.'] : wordsOf(changes) };
  }
  if (!CHANGE_VERB.test(said)) return { kind: 'say' };
  const refusal = REFUSALS.find((candidate) => candidate.match.test(said));
  return refusal === undefined ? { kind: 'say' } : { kind: 'refused', reason: refusal.reason };
}

/** The state after `changes`. */
export function applyTuning(now: SoundState, changes: readonly TuningChange[]): SoundState {
  let next = { ...now };
  for (const change of changes) {
    next =
      change.key === 'persona.fillers'
        ? { ...next, fillers: change.value === 'true' }
        : { ...next, chattiness: change.value as Chattiness };
  }
  return next;
}
