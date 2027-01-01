// S10.12 — Shared concierge Google account plus-tag routing and ~60 s pre-start join scheduling.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONCIERGE_JOIN_BEFORE_SECONDS,
  createGoogleReader,
  parsePlusTag,
  plusTagAddress,
  routeConciergeEvents,
} from '../../../src/adapters/calendar/google/index.js';
import type { JoinRules } from '../../../src/meetings/rules.js';
import { createMeetingScheduler } from '../../../src/meetings/scheduler.js';
import { createCalendarSync } from '../../../src/meetings/sync.js';
import { parseInstallSetting } from '../../../src/settings/install.js';
import { meetingsOf } from '../../../src/settings/schema.js';
import { meetingStore } from '../../meetings/store-rig.js';
import { CLIENT_ID, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';

const NOW = Date.parse('2026-12-15T10:00:00.000Z');
const START_ALPHA = '2026-12-15T10:10:00.000Z';
const START_BETA = '2026-12-15T10:20:00.000Z';
const CONCIERGE = 'concierge@example.com';

const rulesFor = (inviteAddress: string): JoinRules => ({
  settings: {
    ...meetingsOf({}),
    select: 'attendee',
    invite_address: inviteAddress,
    auto_join: 'anyone',
    join_before_seconds: CONCIERGE_JOIN_BEFORE_SECONDS,
  },
  countries: ['US'],
  wayIn: () => 'usable',
  notesByPhone: false,
  takesLastCall: () => false,
  notesPossible: false,
  forNotes: () => undefined,
  operatorAddresses: [],
});

describe('S10.12: shared concierge plus-tag routing', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it('parses and builds plus-tag addresses case-insensitively and ignores bare or mismatched addresses', () => {
    expect(plusTagAddress('Concierge@Example.com', 'Alpha')).toBe('concierge+alpha@example.com');
    expect(parsePlusTag('CONCIERGE+ALPHA@EXAMPLE.COM', CONCIERGE)).toBe('alpha');
    expect(parsePlusTag('mailto:concierge+beta@example.com', CONCIERGE)).toBe('beta');
    expect(parsePlusTag('concierge@example.com', CONCIERGE)).toBeUndefined();
    expect(parsePlusTag('concierge+@example.com', CONCIERGE)).toBeUndefined();
    expect(parsePlusTag('other+alpha@example.com', CONCIERGE)).toBeUndefined();
    expect(parsePlusTag('concierge+alpha@other.example.com', CONCIERGE)).toBeUndefined();
  });

  it('validates install-level concierge.google settings', () => {
    expect(parseInstallSetting('concierge.google.account', 'Concierge@Example.com')).toEqual({
      key: 'concierge.google.account',
      value: 'concierge@example.com',
    });
    expect(() => parseInstallSetting('concierge.google.account', 'concierge+alpha@example.com')).toThrow();
    expect(parseInstallSetting('concierge.google.client_id', CLIENT_ID)).toEqual({
      key: 'concierge.google.client_id',
      value: CLIENT_ID,
    });
    expect(parseInstallSetting('concierge.google.poll_seconds', '45')).toEqual({
      key: 'concierge.google.poll_seconds',
      value: '45',
    });
    expect(() => parseInstallSetting('concierge.google.poll_seconds', '10')).toThrow();
    expect(() => parseInstallSetting('concierge.google.poll_seconds', '90')).toThrow();
  });

  it('routes two invitations on one shared concierge account to alpha and beta and schedules join ~60 s before start', async () => {
    const google = await fakeGoogle([
      googleEvent('alpha-invite@example.com', START_ALPHA, {
        summary: 'Alpha screening',
        attendees: [{ email: 'CONCIERGE+Alpha@example.com' }],
        hangoutLink: 'https://meet.google.com/aaa-bbbb-ccc',
      }),
      googleEvent('beta-invite@example.com', START_BETA, {
        summary: 'Beta screening',
        attendees: [{ email: 'concierge+beta@example.com' }],
        hangoutLink: 'https://meet.google.com/ddd-eeee-fff',
      }),
      googleEvent('unmatched-bare@example.com', START_ALPHA, {
        summary: 'Unmatched bare concierge invite',
        attendees: [{ email: 'concierge@example.com' }],
        hangoutLink: 'https://meet.google.com/ggg-hhhh-iii',
      }),
      googleEvent('unmatched-other@example.com', START_BETA, {
        summary: 'Unmatched unknown tag',
        attendees: [{ email: 'concierge+gamma@example.com' }],
        hangoutLink: 'https://meet.google.com/jjj-kkkk-lll',
      }),
    ]);
    closers.push(() => google.close());

    // One shared OAuth grant backing both receptionists.
    const sharedReader = createGoogleReader({
      settings: { clientId: CLIENT_ID, calendar: 'primary' },
      clientSecret: async () => Secret.of(google.clientSecret),
      refreshToken: async () => Secret.of(google.refreshToken),
      fetchImpl: google.fetchImpl,
      now: () => NOW,
    });

    // Direct routing helper check: unmatched invites are dropped and counted without PII.
    const rawList = await sharedReader.list(
      { from: new Date(NOW).toISOString(), to: new Date(NOW + 24 * 60 * 60_000).toISOString() },
      AbortSignal.timeout(5_000),
    );
    let unmatchedCount = 0;
    const routed = routeConciergeEvents(
      rawList.events,
      CONCIERGE,
      [{ slug: 'alpha' }, { slug: 'beta', aliases: ['sales'] }],
      { onUnmatched: (n) => (unmatchedCount = n) },
    );
    expect(routed.get('alpha')?.map((e) => e.uid)).toEqual(['alpha-invite@example.com']);
    expect(routed.get('beta')?.map((e) => e.uid)).toEqual(['beta-invite@example.com']);
    expect(unmatchedCount).toBe(2);

    // End-to-end sync + scheduler per receptionist using the shared concierge reader.
    let clock = NOW;
    const { store: storeAlpha } = await meetingStore(() => clock);
    const { store: storeBeta } = await meetingStore(() => clock);

    const alphaSync = createCalendarSync({
      reader: async () => sharedReader,
      store: storeAlpha,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'alpha')),
      publish: () => {},
      report: async () => {},
      now: () => clock,
    });
    const betaSync = createCalendarSync({
      reader: async () => sharedReader,
      store: storeBeta,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'beta')),
      publish: () => {},
      report: async () => {},
      now: () => clock,
    });

    await alphaSync.run();
    await betaSync.run();

    const alphaInvites = await storeAlpha.invitations(new Date(NOW).toISOString());
    const betaInvites = await storeBeta.invitations(new Date(NOW).toISOString());
    expect(alphaInvites.map((m) => m.eventUid)).toEqual(['alpha-invite@example.com']);
    expect(betaInvites.map((m) => m.eventUid)).toEqual(['beta-invite@example.com']);

    const alphaJoined: string[] = [];
    const betaJoined: string[] = [];
    const schedAlpha = createMeetingScheduler({
      store: storeAlpha,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'alpha')),
      publish: () => {},
      join: (m) => alphaJoined.push(m.eventUid),
      now: () => clock,
    });
    const schedBeta = createMeetingScheduler({
      store: storeBeta,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'beta')),
      publish: () => {},
      join: (m) => betaJoined.push(m.eventUid),
      now: () => clock,
    });

    // At 61 s before alpha start: neither joins yet.
    clock = Date.parse(START_ALPHA) - 61_000;
    await schedAlpha.look();
    await schedBeta.look();
    expect(alphaJoined).toEqual([]);
    expect(betaJoined).toEqual([]);

    // At 60 s before alpha start: only alpha joins its own meeting.
    clock = Date.parse(START_ALPHA) - 60_000;
    await schedAlpha.look();
    await schedBeta.look();
    expect(alphaJoined).toEqual(['alpha-invite@example.com']);
    expect(betaJoined).toEqual([]);

    // At 60 s before beta start: beta joins its own meeting.
    clock = Date.parse(START_BETA) - 60_000;
    await schedAlpha.look();
    await schedBeta.look();
    expect(betaJoined).toEqual(['beta-invite@example.com']);
  });
});
