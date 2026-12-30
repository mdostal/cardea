// PANT-4311: which room a link leads to, however it is written. Invented links and numbers only.
import { describe, expect, it } from 'vitest';
import { roomKeys, roomsOf } from '../../src/meetings/rooms.js';

const TEAMS = '19%3ameeting_Example000%40thread.v2';
const SAME: Record<string, string[]> = {
  google_meet: [
    'https://meet.google.com/abc-defg-hij',
    'https://meet.google.com/abc-defg-hij?authuser=1',
    'https://meet.google.com/abc-defg-hij/?pli=1&hs=122',
    'https://MEET.google.com/ABC-defg-hij',
  ],
  zoom: [
    'https://zoom.us/j/00000000000',
    'https://us02web.zoom.us/j/00000000000?pwd=example',
    'https://example.zoom.us/j/00000000000/',
    'https://zoom.us/w/00000000000?pwd=other',
    'https://us02web.zoom.us/wc/00000000000/join',
  ],
  teams: [
    `https://teams.microsoft.com/l/meetup-join/${TEAMS}/0?context=%7b%7d`,
    'https://teams.microsoft.com/l/meetup-join/19:meeting_Example000@thread.v2/0',
  ],
  webex: [
    'https://example.webex.com/example/j.php?MTID=m0000example',
    'https://example.webex.com/example/j.php?MTID=m0000example&authuser=1',
  ],
  unknown: ['https://calls.example.com/room/7?pwd=a', 'https://CALLS.example.com/room/7/'],
};

describe('the room behind a link (PANT-4311)', () => {
  it.each(Object.entries(SAME))('%s: written differently it is one room', (platform, links) => {
    expect(new Set(links.flatMap((link) => roomsOf(platform, { link }))).size).toBe(1);
  });

  it('other meetings are other rooms', () => {
    const links = [
      ...Object.values(SAME).map(([first]) => first as string),
      'https://meet.google.com/abc-defg-hik',
      'https://zoom.us/j/00000000001',
      'https://zoomgov.com/j/00000000000',
      'https://zoom.us/my/example',
      'https://teams.microsoft.com/meet/00000000000',
      'https://example.webex.com/meet/example',
      'https://other.webex.com/meet/example',
      'https://calls.example.com/room/7?id=2',
      'https://calls.example.com/room/8',
    ];
    expect(new Set(links.flatMap((link) => roomsOf('unknown', { link }))).size).toBe(links.length);
  });

  it.each(['tacv2', 'skype'])('two meetings of one Teams channel (%s) are two rooms, one meeting is one', (kind) => {
    const channel = `https://teams.microsoft.com/l/meetup-join/19%3aExample%40thread.${kind}`;
    const room = (link: string) => roomsOf('teams', { link })[0];
    expect(room(`${channel}/1700000000001?context=a`)).not.toBe(room(`${channel}/1700000000002?context=a`));
    expect(room(`${channel}/1700000000001?context=a`)).toBe(room(`${channel}/1700000000001/`));
  });

  it('a Zoom meeting by its number on the phone is the one behind its link', () => {
    const dialIn = { e164: '+16465550142', digits: ',,00000000000#,,,,*000000#' };
    expect(roomsOf('zoom', { dialIn })).toContain(roomsOf('zoom', { link: 'https://zoom.us/j/00000000000' })[0]);
    expect(roomsOf('google_meet', { dialIn: { ...dialIn, digits: ',,000000000#' } })).toHaveLength(1);
  });

  it('is kept as a hash that needs the salt of the install', () => {
    const target = { link: 'https://zoom.us/j/00000000000' };
    const [one] = roomKeys('salt-a', 'zoom', target);
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(roomKeys('salt-b', 'zoom', target)).not.toEqual([one]);
  });
});
