// The words of an approval (PANT-3612): receptionists and assistants by the names the operator gave them, adapters by
// the name of the company or service. Only operator-chosen names and Cardea's own labels come from here; a name from
// outside (a caller, a guest, a web page, an imported character) never does.
import { ADAPTER_LABELS, CONNECTION_LABELS } from '../../adapters/labels.js';
import { readAssistantsIfAny, readShownNames } from '../../assistants/store.js';
import { parseConnectionKey } from '../../channels/connection.js';
import { DEFAULT_CHARACTER_ID, receptionistCharacterId, receptionistSlugs } from '../../character/library.js';
import { ttsAdapterIdForProvider } from '../../character/voice.js';
import type { ApprovalCheck } from '../types.js';

/** Nothing but name characters: letters, digits and the marks names have. */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.,()+-]*$/u;
/** The start of another sentence, which a name could use to pass for Cardea's own words. */
const NEW_SENTENCE = /[\p{Ll}\p{N}]{3,}[.,] /u;

/** A name inside a sentence: as it is when it reads as a name, else on one line and in quotes. */
export function nameInText(name: string): string {
  const line = name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return PLAIN_NAME.test(line) && !NEW_SENTENCE.test(line) ? line : JSON.stringify(line);
}

/** `a`, `a and b`, `a, b and c`. */
export const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * What to call each receptionist of `slugs` in a sentence: the operator's own name for it, else who answers there,
 * else its business. One that shares that with another gets its full name from the list. An unknown one, or an install
 * that cannot be read, keeps the short name: words never stop an approval.
 */
export async function receptionistNames(
  check: ApprovalCheck | undefined,
  slugs: readonly string[],
): Promise<(slug: string) => string> {
  if (check === undefined || slugs.length === 0) return (slug) => slug;
  try {
    const shown = await readShownNames(check.home, slugs);
    const { assistants, pairings } = await readAssistantsIfAny(check.home);
    const usual = (role: string) => {
      const holder = pairings.find((one) => one.role === role)?.defaultAssistant;
      return assistants.find((one) => one.slug === holder)?.name;
    };
    const all = pairings.map(({ role }) => usual(role)?.toLowerCase());
    return (slug) => {
      const full = shown.get(slug);
      if (full === undefined) return slug;
      const short = usual(slug);
      const alone = short !== undefined && all.filter((name) => name === short.toLowerCase()).length === 1;
      return nameInText(full.named || !alone ? full.name : short);
    };
  } catch {
    return (slug) => slug;
  }
}

/** The names of the install's assistants by short name; one that is not there keeps its short name. */
export async function assistantNames(check: ApprovalCheck | undefined): Promise<(slug: string) => string> {
  try {
    const { assistants } = check === undefined ? { assistants: [] } : await readAssistantsIfAny(check.home);
    return (slug) => {
      const name = assistants.find((one) => one.slug === slug)?.name;
      return name === undefined ? slug : nameInText(name);
    };
  } catch {
    return (slug) => slug;
  }
}

/** An approval summary from the text the terminal shows, with the receptionist in `field` by its name. */
export function byName<I extends object>(text: (input: I) => string, field = 'slug') {
  return async (input: I, check?: ApprovalCheck): Promise<string> => {
    const slug = (input as Record<string, unknown>)[field];
    if (typeof slug !== 'string') return text(input);
    const nameOf = await receptionistNames(check, [slug]);
    return text({ ...input, [field]: nameOf(slug) });
  };
}

/** What an adapter is called on screen, such as `Gmail` for `channel.gmail`; its id where it has no name. */
export const adapterName = (id: string): string => ADAPTER_LABELS[id]?.label ?? id;

/** A connection by its key: `Gmail`, or `Gmail (work)` for a second account. */
export function connectionName(key: string): string {
  const { id, account } = parseConnectionKey(key);
  return account === undefined ? adapterName(id) : `${adapterName(id)} (${account})`;
}

/** A capability as the Settings screen calls it, inside a sentence: `the booking calendar`. */
export function capabilityName(capability: string): string {
  const label = CONNECTION_LABELS[capability]?.label;
  if (label === undefined) return `the ${capability.replaceAll('_', ' ')}`;
  // AI and CRM keep their capitals.
  return `the ${/^\p{Lu}{2}/u.test(label) ? label : `${label.charAt(0).toLowerCase()}${label.slice(1)}`}`;
}

/** The company a voice comes from: `OpenAI` for `tts.openai` or `openai`. */
export function voiceCompany(provider: string): string {
  const label = ADAPTER_LABELS[ttsAdapterIdForProvider(provider) ?? provider]?.label;
  return label === undefined ? nameInText(provider) : label.replace(/ voice$/i, '');
}

/** A setting's key as words: `booking mode` for `booking.mode`. */
export const settingWords = (key: string): string => key.replace(/[._]+/g, ' ');

/**
 * What to call a face of the library in a sentence (PANT-3613): Cardea's plain face, or the face the assistants who
 * wear it wear, by their names. A face's own name came from its maker, so it is outside text and stays out of
 * approval sentences, as does its library id; an unread install or a face nobody wears is "a face in the library".
 */
export async function faceNames(check: ApprovalCheck | undefined): Promise<(id: string) => string> {
  const unworn = (id: string) => (id === DEFAULT_CHARACTER_ID ? "Cardea's plain face" : 'a face in the library');
  if (check === undefined) return unworn;
  try {
    const { assistants } = await readAssistantsIfAny(check.home);
    const worn = new Map(
      receptionistSlugs(check.home).map((slug) => [slug, receptionistCharacterId(check.home, slug)]),
    );
    const desks = (id: string) => [...worn].filter(([, on]) => on === id).map(([slug]) => slug);
    const nameOfDesk = await receptionistNames(check, [...worn.keys()]);
    return (id) => {
      if (id === DEFAULT_CHARACTER_ID) return unworn(id);
      const names = [
        ...new Set([
          ...assistants.filter((one) => one.character === id).map((one) => nameInText(one.name)),
          ...desks(id).map(nameOfDesk),
        ]),
      ].sort();
      return names.length === 0 ? unworn(id) : `the face ${listed(names)} ${names.length === 1 ? 'wears' : 'wear'}`;
    };
  } catch {
    return unworn;
  }
}
