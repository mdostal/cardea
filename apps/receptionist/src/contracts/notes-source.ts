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
