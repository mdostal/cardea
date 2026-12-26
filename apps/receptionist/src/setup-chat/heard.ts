// What code hears in a setup chat message beside the model's notes (PANT-3516). A long message that says what the
// assistants should do fills the empty job of each role it fits, even when the model left every job empty; what
// this install does not do yet goes on the "for later" list in the person's own words. Pure: the words are data.
import { plain } from '../meetings/behaviour/text.js';
import { cleanValue, DRAFT_CAPS, KIND_WORDS, type RoleKind, type SetupDraft } from './draft.js';

/** The words that say a part of a message is about a kind of role. One part may fit several. */
const KIND_CUES: Readonly<Record<RoleKind, RegExp>> = Object.freeze({
  'external-receptionist':
    /\b(?:calls?|callers?|calling|phones?|answer(?:s|ing)?|front desk|reception\w*|messages?|forward\w*|book(?:s|ing|ings)?|appointments?|meetings?|calendars?|schedul\w*|external|outside|visitors?|guests?)\b/,
  'general-screener':
    /\b(?:screen\w*|strangers?|unknown|spam\w*|robocall\w*|vet(?:s|ting)?|filter\w*|block\w*|gatekeep\w*)\b/,
  sales: /\b(?:sales?|sell\w*|customers?|clients?|leads?|prospects?|quotes?|pricing|deals?|demos?|buyers?)\b/,
  'internal-assistant':
    /\b(?:team|staff|colleagues?|employees?|coworkers?|internal|inside|notes?|note-?taking|reminders?|tasks?|to-?dos?|summar\w*|follow[- ]?ups?|calendars?|schedul\w*|e-?mails?|inbox)\b/,
});

/** What is asked for but is another product's (D56): outreach, lookup and funnels plug in from elsewhere. */
const LATER_CUES: readonly { what: string; cue: RegExp }[] = [
  {
    what: 'outreach',
    cue: /\b(?:outreach|outbound|cold (?:calls?|calling|e-?mails?|messages?)|reach(?:ing)? out to|prospecting|campaigns?)\b/,
  },
  { what: 'funnels', cue: /\b(?:funnels?|drip|nurtur\w*|sequences?)\b/ },
  { what: 'lookup', cue: /\b(?:look(?:ing)? up (?:leads|people|companies|contacts)|lead lookup|enrich\w*|scrap\w*)\b/ },
  { what: 'social media', cue: /\b(?:social media|instagram|facebook|tiktok|twitter|posting)\b/ },
];

export const LATER_MAX = 8;

/** The parts of a message, small enough that each says one thing. */
export const partsOf = (text: string): string[] =>
  text
    .split(/[.!?;\n\u2022]+|,\s*(?:and|also|plus|then)\s+|\s+-\s+/i)
    .map((one) => one.replace(/^[\s,*-]+|[\s,]+$/g, '').trim())
    .filter((one) => one.split(/\s+/).length >= 3);

export interface Heard {
  /** For each kind of role, the parts of the message about it. */
  jobs: Map<RoleKind, string[]>;
  /** What is asked for but not done here yet, in the person's words; `what` names it in Cardea's. */
  later: { what: string; text: string }[];
}

export function hear(text: string): Heard {
  const jobs = new Map<RoleKind, string[]>();
  const later: Heard['later'] = [];
  for (const part of partsOf(text)) {
    const words = plain(part);
    const not = LATER_CUES.find(({ cue }) => cue.test(words));
    if (not !== undefined) {
      later.push({ what: not.what, text: part });
      continue;
    }
    for (const [kind, cue] of Object.entries(KIND_CUES) as [RoleKind, RegExp][]) {
      if (cue.test(words)) jobs.set(kind, [...(jobs.get(kind) ?? []), part]);
    }
  }
  return { jobs, later };
}

/**
 * Fills the empty job of every role the message fits, from its own words. A job somebody already wrote, by hand or in
 * the chat, is left as it is, and so is a part Create already made or asked for. Returns the roles it filled.
 */
export function fillJobs(draft: SetupDraft, heard: Heard, frozen: ReadonlySet<string>): string[] {
  const filled: string[] = [];
  for (const role of draft.roles) {
    if (role.job !== undefined || role.kind === undefined || frozen.has(role.id)) continue;
    const parts = heard.jobs.get(role.kind.value);
    if (parts === undefined || parts.length === 0) continue;
    const job = cleanValue(parts.join('; '), DRAFT_CAPS.job);
    if (job === undefined) continue;
    role.job = { value: job, source: 'said' };
    filled.push(role.id);
  }
  return filled;
}

/** Puts what is not done here yet on the list for later, once each; returns what it added. */
export function noteLater(draft: SetupDraft, heard: Heard): Heard['later'] {
  const list = draft.later ?? [];
  const added: Heard['later'] = [];
  for (const one of heard.later) {
    const text = cleanValue(one.text, DRAFT_CAPS.job);
    if (text === undefined || list.length >= LATER_MAX) continue;
    if (list.some((held) => held.toLowerCase() === text.toLowerCase())) continue;
    list.push(text);
    added.push({ what: one.what, text });
  }
  if (list.length > 0) draft.later = list;
  return added;
}

type Snapshot = Pick<SetupDraft, 'company' | 'assistants' | 'roles' | 'later'>;
export const snapshot = (draft: SetupDraft): Snapshot => structuredClone(pickPlan(draft));
const pickPlan = (draft: SetupDraft): Snapshot => ({
  ...(draft.company === undefined ? {} : { company: draft.company }),
  assistants: draft.assistants,
  roles: draft.roles,
  ...(draft.later === undefined ? {} : { later: draft.later }),
});

const list = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The parts of the plan that differ between `before` and `draft`, in Cardea's words. */
export function changedParts(before: Snapshot, draft: SetupDraft): string[] {
  const parts: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const nameOf = (id: string) =>
    draft.assistants.find((one) => one.id === id)?.name?.value ??
    before.assistants.find((one) => one.id === id)?.name?.value ??
    'an assistant';
  if (!same(before.company, draft.company)) parts.push('the company');
  for (const one of draft.assistants) {
    const old = before.assistants.find(({ id }) => id === one.id);
    if (old === undefined) {
      parts.push(`a new assistant${one.name === undefined ? '' : `, ${one.name.value}`}`);
      continue;
    }
    const what = (['name', 'manner', 'character'] as const).filter((key) => !same(old[key], one[key]));
    const words = { name: 'name', manner: 'manner', character: 'character' };
    if (what.length > 0) parts.push(`${nameOf(one.id)}'s ${list(what.map((key) => words[key]))}`);
  }
  for (const old of before.assistants) {
    if (!draft.assistants.some(({ id }) => id === old.id)) parts.push(`took out ${nameOf(old.id)}`);
  }
  const roleWords = (kind: RoleKind | undefined) => (kind === undefined ? 'a role' : `the role to ${KIND_WORDS[kind]}`);
  for (const role of draft.roles) {
    const old = before.roles.find(({ id }) => id === role.id);
    if (old === undefined) {
      parts.push(`a new role${role.kind === undefined ? '' : ` to ${KIND_WORDS[role.kind.value]}`}`);
      continue;
    }
    const what: string[] = [];
    if (!same(old.kind, role.kind)) what.push('what it is');
    if (!same(old.job, role.job)) what.push('its job');
    if (!same(old.assistants, role.assistants)) what.push('who does it');
    if (what.length > 0) parts.push(`${roleWords(role.kind?.value)}: ${list(what)}`);
  }
  for (const old of before.roles) {
    if (!draft.roles.some(({ id }) => id === old.id)) parts.push(`took out ${roleWords(old.kind?.value)}`);
  }
  return parts;
}

/** What the reply says changed; only ever said when the draft did change. */
export function changedLine(parts: readonly string[]): string {
  const shown = parts.length > 4 ? [...parts.slice(0, 3), `${parts.length - 3} more`] : parts;
  return `Changed in the plan: ${list(shown)}.`;
}

/** What the reply says of what is not done here yet. */
export function laterLine(added: Heard['later']): string {
  const kinds = [...new Set(added.map(({ what }) => what))];
  const line = `${list(kinds)} ${kinds.length === 1 ? 'is' : 'are'} not something this install does yet, so I listed ${added.length === 1 ? 'it' : 'them'} under "For later" beside the plan, in your words.`;
  return line.replace(/^./, (first) => first.toUpperCase());
}
