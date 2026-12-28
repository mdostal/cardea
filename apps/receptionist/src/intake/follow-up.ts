// Only the approved apply creates this association. No name or join link comes from the browser.

import type { StoredBooking } from '../booking/store.js';
import { readPrivateFile, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import { readHandJoin } from '../meetings/ways.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';

const FILE = 'setup-follow-up.json';
export interface FollowUp {
  host: Slug;
  name: string;
  interviewStarted: string;
  booking?: string;
  attempted?: boolean;
}
function directory(home: HomePath, slug: Slug) {
  const result = containedReceptionistDir(home, slug, { mustExist: true });
  if (!result.ok) throw new Error(result.reason);
  return result.dir as string as HomePath;
}
export function rememberFollowUp(home: HomePath, slug: Slug, value: FollowUp) {
  writePrivateFile(directory(home, slug), FILE, JSON.stringify(value));
}
export function followUpOf(home: HomePath, slug: Slug): FollowUp | undefined {
  const text = readPrivateFile(directory(home, slug), FILE);
  return text === undefined ? undefined : JSON.parse(text);
}
export function dueInterview(plan: FollowUp, booking: StoredBooking, now: number) {
  if (plan.attempted || plan.booking !== booking.id || booking.state !== 'booked' || !booking.meetingUrl) return;
  const start = Date.parse(booking.slotStart);
  if (!(start <= now && now < start + 300000) || (booking.slotEnd && now >= Date.parse(booking.slotEnd))) return;
  const way = readHandJoin(booking.meetingUrl);
  if (way?.platform !== 'google_meet' || !way.link || way.dialIn) return;
  return { way, text: booking.meetingUrl, intake: plan.name };
}

// A matching slug alone is never proof that setup created the helper.
const MARKER = 'made-by-setup';
export function markSetupHelper(home: HomePath, slug: Slug) {
  writePrivateFile(directory(home, slug), MARKER, '1');
}
export function madeBySetup(home: HomePath, slug: Slug) {
  return readPrivateFile(directory(home, slug), MARKER) === '1';
}
