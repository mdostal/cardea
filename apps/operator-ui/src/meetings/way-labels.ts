// The ways into a meeting in the operator's words (PANT-4311).
import type { MeetingWay } from '../api/operations';

export const WAY_LABELS: Readonly<Record<MeetingWay, string>> = {
  browser: 'In a browser of its own',
  dial_in: 'By phone',
  hosted: 'Through a meeting bot service',
  feed: "The meeting's own live feed",
  this_computer: 'Recording on this computer',
  afterwards: "The service's own transcript, afterwards",
};
export const wayLabel = (way: string): string => (WAY_LABELS as Readonly<Record<string, string>>)[way] ?? way;
