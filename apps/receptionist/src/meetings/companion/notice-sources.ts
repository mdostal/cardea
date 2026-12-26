// What the inside step (s18-notice) reads besides the meeting: the brief, the agenda, and the inside knowledge
// levels the receptionist is granted for the operator alone (D58). Read once, when the assistant sits in.
import type { HomePath } from '../../home/resolve.js';
import type { LevelSearch } from '../../knowledge/levels.js';
import { type MeetingSettings, meetingsOf } from '../../settings/schema.js';
import { readSettings } from '../../settings/service.js';
import { openReceptionistFile, type ReceptionistStore } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import type { InsideAssistant } from './inside.js';
import { type NoticeLimits, type NoticeSources, noticeLimitsOf } from './notice.js';

/** Knowledge entries handed to the step, at most, and the characters kept of each. */
export const NOTICE_KNOWLEDGE_ENTRIES = 8;
export const NOTICE_KNOWLEDGE_CHARS = 600;

/** No contact is in view: a level kept per contact gives the step nothing. */
const NO_CONTACT = { contactId: 'companion-inside-step', assurance: 'claimed' } as const;

export async function noticeSources(input: {
  brief: readonly string[];
  agenda: readonly string[];
  /** The receptionist's level search for the operator alone; the agenda's words are what it looks for. */
  search?: LevelSearch;
}): Promise<NoticeSources> {
  return {
    brief: input.brief,
    agenda: input.agenda,
    knowledge: await insideKnowledge(input.search, input.agenda.join(' ')),
  };
}

/**
 * The inside knowledge entries for `words` (the agenda's, or the operator's question on the call screen,
 * s24-ask-cardea): at most 8, 600 characters each. A failed search finds nothing.
 */
export async function insideKnowledge(
  search: LevelSearch | undefined,
  words: string,
): Promise<{ id: string; text: string }[]> {
  const wanted = words.trim();
  const entries = search === undefined || wanted === '' ? [] : await search(wanted, NO_CONTACT).catch(() => []);
  return entries.slice(0, NOTICE_KNOWLEDGE_ENTRIES).map((entry) => ({
    id: entry.id,
    text: `${entry.title}: ${entry.body}`.slice(0, NOTICE_KNOWLEDGE_CHARS),
  }));
}

/**
 * The limits for one meeting (PANT-3493): the meeting receptionist's `meetings.companion.*`, each overridden by the
 * internal role's own `role_*` value when it sets one, read from the role's own file. A failed read throws, so the
 * step does not start: the override may be the stricter.
 */
export async function noticeLimitsFor(
  home: HomePath,
  meeting: { slug: Slug; store: ReceptionistStore; companion: MeetingSettings['companion'] },
  inside: InsideAssistant | undefined,
): Promise<NoticeLimits> {
  if (inside === undefined) return noticeLimitsOf(meeting.companion);
  if (inside.role === meeting.slug) return noticeLimitsOf(meeting.companion, meeting.companion);
  const file = await openReceptionistFile(home, inside.role as Slug);
  try {
    return noticeLimitsOf(meeting.companion, meetingsOf((await readSettings(file.store)).document).companion);
  } finally {
    await file.close();
  }
}
