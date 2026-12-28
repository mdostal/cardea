export interface Notes {
  attendees: string[];
  notes: string;
  transcript: string;
  actions: string[];
  seconds: number;
}

/** What a notetaker's provider says of its bot in one meeting; `unknown` when it does not say (PANT-2763). */
export type NotetakerPresence = 'present' | 'removed' | 'not_admitted' | 'not_invited' | 'unknown';

export interface NotesSource {
  find(start: number, overlaps: (identity: string) => boolean, signal: AbortSignal): Promise<Notes | undefined>;
  /**
   * Whether the notetaker's bot is in the meeting held at this time, where the provider's API says so.
   * Optional: an adapter whose provider gives no bot status leaves it out, and the operator reports a
   * removal instead (meetings.fallback.report).
   */
  presence?(meeting: { startsAt: number; endsAt: number }, signal: AbortSignal): Promise<NotetakerPresence>;
}

export interface Comparison {
  missed: string;
  matches: string;
  cardea: Notes & { decisions: string[] };
  circleback: Notes & { decisions: string[] };
}

export type ComparisonRow = { state: 'waiting' | 'compared' | 'no_match' | 'failed'; result: string | null };
