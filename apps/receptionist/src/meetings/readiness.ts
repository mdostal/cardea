// Whether a receptionist is ready to be sent into a meeting (PANT-3284). Decided from its settings and
// the number of its public entries alone: no text of an entry, no title and no address is in the answer,
// so it can be shown and sent anywhere. Each missing piece comes with the command that adds it.

import { isAnswering } from '../answers/provider.js';
import { answerRulesOf } from '../answers/rules.js';
import { personaOf } from '../settings/persona.js';
import { bookingOf, meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { type JoinerKinds, usableWays } from './joiners.js';

export const READY_ENTRIES = 5;

export const READY_PIECES = [
  'name',
  'purpose',
  'opening_line',
  'public_entries',
  'answering',
  'book_or_message',
  'way_to_end',
] as const;
export type ReadyPiece = (typeof READY_PIECES)[number];

export interface MissingPiece {
  piece: ReadyPiece;
  says: string;
  fix: string;
}

export interface Readiness {
  /** Empty when the receptionist is ready. */
  missing: MissingPiece[];
  /** What the operator chose to happen when something is missing. */
  whenNotReady: 'join' | 'hold';
  /** It books a time in a meeting, rather than only taking a message (a test call tries that). */
  books?: boolean;
}

export interface ReadinessFacts {
  slug: string;
  document: SettingsDocument;
  /** The name it goes by; undefined when its stored rules cannot be read. */
  name: string | undefined;
  publicEntries: number;
  kinds: JoinerKinds;
}

export function readinessOf({ slug, document, name, publicEntries, kinds }: ReadinessFacts): Readiness {
  const meetings = meetingsOf(document);
  const booking = bookingOf(document);
  const answering = document.type !== 'incoming-calls' && isAnswering(document);
  const books =
    booking.mode !== 'off' &&
    booking.event_type !== undefined &&
    booking.hold_in_meetings &&
    (document.adapters.booking ?? null) !== null;
  // Screening takes messages itself; taking part, a question it cannot answer goes into its notes for the operator.
  const takesMessage =
    meetings.stance === 'screen' ||
    (answering && answerRulesOf(document.response_rules)?.when_unknown === 'take_message');
  const ways = usableWays(document, kinds);

  const missing: MissingPiece[] = [];
  const need = (there: boolean, piece: ReadyPiece, says: string, fix: string): void => {
    if (!there) missing.push({ piece, says, fix });
  };
  need((name ?? '').trim() !== '', 'name', 'It has no name.', `Run cardea settings wizard ${slug}.`);
  need(
    personaOf(document).purpose !== undefined,
    'purpose',
    'Nothing says what it is there for.',
    `Run cardea settings set ${slug} persona.purpose "<what it is there for>".`,
  );
  need(
    meetings.opening_line !== undefined,
    'opening_line',
    'It has no opening line of yours, and says the standard one.',
    `Run cardea settings set ${slug} meetings.opening_line "<line>".`,
  );
  need(
    publicEntries >= READY_ENTRIES || meetings.few_entries_ok,
    'public_entries',
    `It knows ${publicEntries} of at least ${READY_ENTRIES} public entries about the company.`,
    `Run cardea knowledge draft ${slug} --from <url or file>, or cardea settings set ${slug} meetings.few_entries_ok true if that is enough.`,
  );
  need(
    answering,
    'answering',
    'Answering is off, so it answers no question.',
    `Run cardea settings rules show ${slug}; it names the next switch.`,
  );
  need(
    books || takesMessage,
    'book_or_message',
    'It can neither book a time in a meeting nor take a message there.',
    `Run cardea settings rules set ${slug} answers --when-unknown take_message, or cardea settings set ${slug} booking.hold_in_meetings true.`,
  );
  need(
    ways.link || ways.dialIn || ways.afterwards === true,
    'way_to_end',
    'It has no working way into a meeting, and so none to leave one.',
    `Run cardea meetings joiners add ${slug} channel.meet-browser.`,
  );
  return { missing, whenNotReady: meetings.when_not_ready, books };
}

/** What is missing in one line, for a notice, a log or a refusal. */
export const missingText = ({ missing }: Pick<Readiness, 'missing'>): string =>
  missing.map(({ says }) => says).join(' ');
