// Which room a meeting is in (PANT-4311): the service and the meeting's own number there, whatever else its link says.
// `?authuser=1`, a passcode, a trailing slash or `us02web.zoom.us` for `zoom.us` make no other room. A link of no known
// shape is its own room, cleaned. Only a keyed hash of a room is stored or compared: it says nothing about the link.
import { createHmac } from 'node:crypto';
import type { MeetingJoinTarget } from '../contracts/meeting.js';
import { hostMatches } from './invite/links.js';

type Target = Pick<MeetingJoinTarget, 'link' | 'dialIn'>;

/** What a link may say beside where it leads. */
const BESIDE = /^(?:authuser|pwd|passcode|hs|pli|omn|from|uname|utm_[a-z]+)$/;

/** The number of a Zoom meeting in its path: `/j/1`, `/w/1`, `/s/1`, `/wc/1/join`, `/wc/join/1`. */
const ZOOM_ID = /^\/(?:j|w|s|wc|wc\/join)\/(\d{9,11})(?:\/|$)/;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

function roomOfLink(link: string): string {
  if (!URL.canParse(link)) return `link:${link.trim()}`;
  const url = new URL(link);
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/+$/, '');
  const on = (...domains: string[]) => domains.some((domain) => hostMatches(host, domain));
  if (on('meet.google.com')) {
    const code = /^\/([a-z]{3}-?[a-z]{4}-?[a-z]{3})$/i.exec(path)?.[1];
    if (code !== undefined) return `google_meet:${code.toLowerCase().replaceAll('-', '')}`;
  }
  if (on('zoom.us', 'zoomgov.com')) {
    // The two clouds give out their numbers apart.
    const cloud = on('zoomgov.com') ? 'zoomgov' : 'zoom';
    const number = ZOOM_ID.exec(`${path}/`)?.[1];
    if (number !== undefined) return `${cloud}:${number}`;
    const own = /^\/my\/([^/]+)$/.exec(path)?.[1];
    if (own !== undefined) return `${cloud}:my:${decoded(own).toLowerCase()}`;
  }
  if (on('teams.microsoft.com', 'teams.live.com')) {
    const [, thread, message] = /^\/l\/meetup-join\/([^/]+)(?:\/([^/]+))?/.exec(path) ?? [];
    if (thread !== undefined) {
      const chat = decoded(thread).toLowerCase();
      // A channel holds many meetings, each under a message of its own.
      return /@thread\.(?:tacv2|skype)$/.test(chat) && message !== undefined
        ? `teams:${chat}:${message}`
        : `teams:${chat}`;
    }
    const number = /^\/meet\/(\d+)$/.exec(path)?.[1];
    if (number !== undefined) return `teams:${number}`;
  }
  if (on('webex.com')) {
    const meeting = url.searchParams.get('MTID');
    if (meeting !== null) return `webex:${host}:${meeting.toLowerCase()}`;
    const own = /^\/(?:meet|join)\/([^/]+)$/.exec(path)?.[1];
    if (own !== undefined) return `webex:${host}:${decoded(own).toLowerCase()}`;
  }
  const rest = [...url.searchParams]
    .filter(([name]) => !BESIDE.test(name.toLowerCase()))
    .map(([name, value]) => `${name}=${value}`)
    .sort();
  return `link:${host}${url.port === '' ? '' : `:${url.port}`}${path}?${rest.join('&')}`;
}

/** The rooms a way in leads to: one for its link, one for its phone number, and the Zoom meeting behind that number. */
export function roomsOf(platform: string, { link, dialIn }: Target): string[] {
  const rooms = new Set<string>();
  if (link !== undefined) rooms.add(roomOfLink(link));
  if (dialIn !== undefined) {
    const digits = dialIn.digits.replace(/[^0-9#*]/g, '');
    rooms.add(`phone:${dialIn.e164}:${digits.replace(/#+$/, '')}`);
    const number = platform === 'zoom' ? /^(\d{9,11})(?:#|$)/.exec(digits)?.[1] : undefined;
    if (number !== undefined) rooms.add(`zoom:${number}`);
  }
  return [...rooms];
}

/** The same rooms as they are stored; `salt` is the install's own. */
export const roomKeys = (salt: string, platform: string, target: Target): string[] =>
  roomsOf(platform, target).map((room) => createHmac('sha256', salt).update(`meeting-room\n${room}`).digest('hex'));
