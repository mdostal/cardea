export interface Notes {
  attendees: string[];
  notes: string;
  transcript: string;
  actions: string[];
  seconds: number;
}

export interface NotesSource {
  find(start: number, overlaps: (identity: string) => boolean, signal: AbortSignal): Promise<Notes | undefined>;
}

export interface Comparison {
  missed: string;
  matches: string;
  cardea: Notes & { decisions: string[] };
  circleback: Notes & { decisions: string[] };
}

export type ComparisonRow = { state: 'waiting' | 'compared' | 'no_match' | 'failed'; result: string | null };
