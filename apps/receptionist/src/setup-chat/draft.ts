// The draft a setup chat writes (PANT-3394): the assistants first, then what each does (the roles), then who
// may do which role. Everything in it is what somebody said, typed by hand, or a guess that is marked as one.
// Pure: it creates nothing and holds no secret. The words in it are data.
import { ASSISTANT_CAPS, ROLE_TEMPLATES } from '../assistants/model.js';
import { withoutNumbers, withoutSecrets } from '../intake/secrets.js';
import { asBrand } from '../store/answers-for.js';

export const ROLE_KINDS = ROLE_TEMPLATES.map((template) => template.id) as [RoleKind, ...RoleKind[]];
export type RoleKind = (typeof ROLE_TEMPLATES)[number]['id'];

/** `said` in the chat, `assumed` by Cardea because nobody said, or `edited` by hand. */
export const DRAFT_SOURCES = ['said', 'assumed', 'edited'] as const;
export type DraftSource = (typeof DRAFT_SOURCES)[number];

export interface DraftValue<T extends string = string> {
  value: T;
  source: DraftSource;
}

export interface DraftAssistant {
  id: string;
  name?: DraftValue;
  /** How it comes across. */
  manner?: DraftValue;
  /** Who it is, in a sentence or two. */
  character?: DraftValue;
}

export interface DraftRole {
  id: string;
  kind?: DraftValue<RoleKind>;
  job?: DraftValue;
  /** Ids of the assistants that may do it; the first answers unless something else is arranged. */
  assistants: string[];
}

export interface SetupDraft {
  company?: DraftValue;
  assistants: DraftAssistant[];
  roles: DraftRole[];
  /** Questions already asked, so that none is asked twice. */
  asked: string[];
  /** The last number given to an id, so that a removed one is never given again. */
  counter: number;
  /** What was asked for that this install does not do yet, in the person's words (PANT-3516). */
  later?: string[];
}

export const DRAFT_CAPS = Object.freeze({
  company: 60,
  name: ASSISTANT_CAPS.name,
  manner: ASSISTANT_CAPS.tone,
  character: ASSISTANT_CAPS.bio,
  job: 280,
  assistants: 8,
  roles: 8,
});

export const DEFAULT_NAME = 'Ada';
export const DEFAULT_MANNER = 'Warm and brief';
export const DEFAULT_COMPANY = 'our office';
export const DEFAULT_KIND: RoleKind = 'external-receptionist';

/** What a role is called on the page and in the chat. */
export const KIND_WORDS: Readonly<Record<RoleKind, string>> = Object.freeze({
  'external-receptionist': 'answer people who call',
  'general-screener': 'screen calls from strangers',
  sales: 'talk with possible customers',
  'internal-assistant': 'help your own team',
});

export const emptyDraft = (): SetupDraft => ({ assistants: [], roles: [], asked: [], counter: 0 });

/** One line of plain text, with keys, codes and phone numbers taken out; undefined when nothing is left. */
export function cleanValue(text: string, max: number): string | undefined {
  const line = withoutNumbers(withoutSecrets(text).text)
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = [...line].slice(0, max).join('').trim();
  return cut === '' || /^(?:\[(?:removed|number)\][\s.,]*)+$/.test(cut) ? undefined : cut;
}

/** A guess never replaces what somebody said or typed. */
function put<T extends string>(old: DraftValue<T> | undefined, value: T, source: DraftSource): DraftValue<T> {
  return source === 'assumed' && old !== undefined && old.source !== 'assumed' ? old : { value, source };
}

export type DraftChange =
  | { what: 'company'; name?: string }
  | { what: 'assistant'; id?: string; name?: string; manner?: string; character?: string }
  | { what: 'role'; id?: string; kind?: RoleKind; job?: string; assistants?: readonly string[] };

/** A change that could not be made; the message says why in plain words. */
export class DraftError extends Error {
  override readonly name = 'DraftError';
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The assistant a name or an id means. */
export const assistantIn = (draft: SetupDraft, idOrName: string): DraftAssistant | undefined =>
  draft.assistants.find((one) => one.id === idOrName) ??
  draft.assistants.find((one) => one.name !== undefined && same(one.name.value, idOrName));

/** Makes one change in `draft` and returns the id it was made on. Without an id something new is added. */
export function change(draft: SetupDraft, wanted: DraftChange, source: DraftSource): string {
  if (wanted.what === 'company') {
    const name = wanted.name === undefined ? undefined : cleanValue(wanted.name, DRAFT_CAPS.company);
    if (name === undefined) throw new DraftError('The company name is empty.');
    draft.company = put(draft.company, asBrand(name), source);
    return 'company';
  }
  if (wanted.what === 'assistant') {
    const name = wanted.name === undefined ? undefined : cleanValue(wanted.name, DRAFT_CAPS.name);
    const manner = wanted.manner === undefined ? undefined : cleanValue(wanted.manner, DRAFT_CAPS.manner);
    const character = wanted.character === undefined ? undefined : cleanValue(wanted.character, DRAFT_CAPS.character);
    if (wanted.name !== undefined && name === undefined) throw new DraftError('An assistant needs a name.');
    const twin = name === undefined ? undefined : assistantIn(draft, name);
    let one = wanted.id === undefined ? twin : draft.assistants.find(({ id }) => id === wanted.id);
    if (wanted.id !== undefined && one === undefined) throw new DraftError('That assistant is not in the draft.');
    if (twin !== undefined && twin !== one) throw new DraftError(`There is already an assistant called ${name}.`);
    if (one === undefined) {
      if (draft.assistants.length >= DRAFT_CAPS.assistants) {
        throw new DraftError(`A draft holds at most ${DRAFT_CAPS.assistants} assistants.`);
      }
      draft.counter += 1;
      one = { id: `a${draft.counter}` };
      draft.assistants.push(one);
    }
    if (name !== undefined) one.name = put(one.name, name, source);
    if (manner !== undefined) one.manner = put(one.manner, manner, source);
    else if (wanted.manner !== undefined && source === 'edited') delete one.manner;
    if (character !== undefined) one.character = put(one.character, character, source);
    else if (wanted.character !== undefined && source === 'edited') delete one.character;
    return one.id;
  }
  const holders = wanted.assistants?.map((given) => {
    const found = assistantIn(draft, given);
    if (found === undefined) throw new DraftError('That assistant is not in the draft.');
    return found.id;
  });
  let role = wanted.id === undefined ? undefined : draft.roles.find(({ id }) => id === wanted.id);
  if (wanted.id !== undefined && role === undefined) throw new DraftError('That role is not in the draft.');
  if (role === undefined) {
    if (draft.roles.length >= DRAFT_CAPS.roles)
      throw new DraftError(`A draft holds at most ${DRAFT_CAPS.roles} roles.`);
    draft.counter += 1;
    role = { id: `r${draft.counter}`, assistants: [] };
    draft.roles.push(role);
  }
  if (wanted.kind !== undefined) role.kind = put(role.kind, wanted.kind, source);
  const job = wanted.job === undefined ? undefined : cleanValue(wanted.job, DRAFT_CAPS.job);
  // A job typed by hand is never replaced from the chat (PANT-3516); only a hand edit changes it.
  if (job !== undefined && !(source !== 'edited' && role.job?.source === 'edited'))
    role.job = put(role.job, job, source);
  else if (wanted.job !== undefined && source === 'edited') delete role.job;
  if (holders !== undefined) role.assistants = [...new Set(holders)];
  return role.id;
}

/** Takes one assistant or role out; a role keeps the others that may do it. */
export function remove(draft: SetupDraft, id: string): boolean {
  const before = draft.assistants.length + draft.roles.length;
  draft.assistants = draft.assistants.filter((one) => one.id !== id);
  draft.roles = draft.roles.filter((one) => one.id !== id);
  for (const role of draft.roles) role.assistants = role.assistants.filter((held) => held !== id);
  return draft.assistants.length + draft.roles.length < before;
}

export const GAPS = [
  'name',
  'manner',
  'more_assistants',
  'company',
  'roles',
  'role_assistant',
  'assistant_role',
] as const;
export interface Gap {
  what: (typeof GAPS)[number];
  /** The assistant or role it is about. */
  about?: string;
}
export const gapKey = ({ what, about }: Gap): string => (about === undefined ? what : `${what}:${about}`);

const nameOf = (draft: SetupDraft, id: string): string =>
  draft.assistants.find((one) => one.id === id)?.name?.value ?? 'your assistant';

/** What is still open, in the order it is asked: the assistants, then the roles, then who does which. */
export function gapsOf(draft: SetupDraft): Gap[] {
  const asked = new Set(draft.asked);
  const once = (gap: Gap): Gap[] => (asked.has(gapKey(gap)) ? [] : [gap]);
  const gaps: Gap[] = [];
  if (draft.assistants.length === 0) gaps.push({ what: 'name' });
  for (const one of draft.assistants) if (one.name === undefined) gaps.push({ what: 'name', about: one.id });
  for (const one of draft.assistants)
    if (one.manner === undefined) gaps.push(...once({ what: 'manner', about: one.id }));
  if (draft.assistants.length < 2 && draft.roles.length < 2) gaps.push(...once({ what: 'more_assistants' }));
  if (draft.company === undefined) gaps.push(...once({ what: 'company' }));
  if (draft.roles.length === 0 || draft.roles.some((role) => role.kind === undefined)) gaps.push({ what: 'roles' });
  for (const role of draft.roles)
    if (role.assistants.length === 0) gaps.push({ what: 'role_assistant', about: role.id });
  if (draft.roles.length > 0) {
    for (const one of draft.assistants) {
      if (!draft.roles.some((role) => role.assistants.includes(one.id))) {
        gaps.push(...once({ what: 'assistant_role', about: one.id }));
      }
    }
  }
  return gaps;
}

/** The question for one gap, in Cardea's own words. */
export function questionFor(draft: SetupDraft, gap: Gap): string {
  const who = gap.about === undefined ? '' : nameOf(draft, gap.about);
  switch (gap.what) {
    case 'name':
      return 'What should your assistant be called?';
    case 'manner':
      return `How should ${who} come across: warm and brief, or something else?`;
    case 'more_assistants':
      return `Is ${nameOf(draft, draft.assistants[0]?.id ?? '')} enough, or would you like another assistant too?`;
    case 'company':
      return 'Which company do they answer for, or is it only for you?';
    case 'roles':
      return `What should ${draft.assistants.length > 1 ? 'they' : nameOf(draft, draft.assistants[0]?.id ?? '')} do: answer people who call, screen strangers, talk with possible customers, or help your own team?`;
    case 'role_assistant': {
      const kind = draft.roles.find((role) => role.id === gap.about)?.kind?.value;
      return `Who should ${kind === undefined ? 'do that' : KIND_WORDS[kind]}: ${draft.assistants.map((one) => nameOf(draft, one.id)).join(' or ')}?`;
    }
    case 'assistant_role':
      return `And what should ${who} do?`;
  }
}

/** With one assistant there is nobody else to do a role, so it is not asked. */
export function settle(draft: SetupDraft): void {
  const only = draft.assistants.length === 1 ? draft.assistants[0] : undefined;
  if (only === undefined) return;
  for (const role of draft.roles) if (role.assistants.length === 0) role.assistants = [only.id];
}

/** What must be there before anything can be created, in plain words; empty when it can. */
export function missingFor(draft: SetupDraft): string[] {
  const missing: string[] = [];
  if (draft.assistants.length === 0) missing.push('an assistant');
  if (draft.assistants.some((one) => one.name === undefined)) missing.push('a name for every assistant');
  if (draft.roles.length === 0) missing.push('something for them to do');
  if (draft.roles.some((role) => role.kind === undefined)) missing.push('what each role is');
  if (draft.roles.some((role) => role.assistants.length === 0)) missing.push('who does each role');
  return missing;
}

/** "Just set it up": every open place gets its default, marked as a guess. */
export function fillDefaults(draft: SetupDraft): void {
  if (draft.assistants.length === 0) change(draft, { what: 'assistant', name: DEFAULT_NAME }, 'assumed');
  for (const one of draft.assistants) {
    if (one.name === undefined) {
      const free = [DEFAULT_NAME, 'Robin', 'Sam', 'Alex', 'Kim', 'Noor', 'Lee', 'Max'].find(
        (name) => assistantIn(draft, name) === undefined,
      );
      one.name = { value: free ?? `Assistant ${one.id}`, source: 'assumed' };
    }
    one.manner ??= { value: DEFAULT_MANNER, source: 'assumed' };
  }
  draft.company ??= { value: DEFAULT_COMPANY, source: 'assumed' };
  const first = draft.assistants[0];
  if (draft.roles.length === 0) change(draft, { what: 'role', kind: DEFAULT_KIND }, 'assumed');
  for (const role of draft.roles) {
    role.kind ??= { value: DEFAULT_KIND, source: 'assumed' };
    if (role.assistants.length === 0 && first !== undefined) role.assistants = [first.id];
  }
  const key = gapsOf(draft).map(gapKey);
  draft.asked = [...new Set([...draft.asked, ...key])];
}
