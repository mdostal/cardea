// What the inside step (s18-notice) reads besides the meeting: the brief, the agenda, and the inside knowledge
// levels the receptionist is granted for the operator alone (D58). Read once, when the assistant sits in.
import type { LevelSearch } from '../../knowledge/levels.js';
import type { NoticeSources } from './notice.js';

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
  const words = input.agenda.join(' ').trim();
  const entries =
    input.search === undefined || words === '' ? [] : await input.search(words, NO_CONTACT).catch(() => []);
  return {
    brief: input.brief,
    agenda: input.agenda,
    knowledge: entries.slice(0, NOTICE_KNOWLEDGE_ENTRIES).map((entry) => ({
      id: entry.id,
      text: `${entry.title}: ${entry.body}`.slice(0, NOTICE_KNOWLEDGE_CHARS),
    })),
  };
}
