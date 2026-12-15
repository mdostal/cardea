export type OutreachReason = 'marked' | 'campaign' | 'unknown';
export interface OutreachCheck {
  check(person: string): Promise<'campaign' | 'clear' | 'unknown'>;
}
