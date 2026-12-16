// PANT-2802: the meeting-join conformance suite with a `google_meet` subject. Every other subject joins
// a Zoom link over a fake bot; this one takes a Meet link through the shipped `googleMeet` and `meetPage`
// against Meet page fixtures in a real DOM (see `meeting-joiners/pages/google-meet.ts`).
import * as vitest from 'vitest';
import { afterAll, describe, expect, it } from 'vitest';
import { meetFixture } from '../support/meet-pages.js';
import { MEETING_JOIN_CASES, meetingJoinConformance } from './meeting-join.suite.js';
import { closeGoogleMeetPages, GOOGLE_MEET_PAGES_ID, subject } from './meeting-joiners/pages/google-meet.js';

afterAll(() => closeGoogleMeetPages());

const names: string[] = [];
meetingJoinConformance(subject, {
  describe: vitest.describe,
  it: (name, fn) => {
    names.push(name);
    vitest.it(name, fn);
  },
  expect: vitest.expect,
});

describe('meeting join conformance on Google Meet pages', () => {
  it('is a google_meet subject and runs every case of the suite', async () => {
    const one = await subject.create();
    expect(subject.id).toBe(GOOGLE_MEET_PAGES_ID);
    expect(one.target.platform).toBe('google_meet');
    expect(one.joiner.canJoin(one.target)).toBe(true);
    expect(names).toEqual(expect.arrayContaining(Object.values(MEETING_JOIN_CASES)));
    expect(subject.outcomes).toEqual(['joined', 'not_admitted']);
    await one.dispose();
  });

  it('says which pages it ran on', () => {
    const pages = ['join-now', 'ask-to-join', 'request-denied', 'microphone-problem', 'participant-joined'];
    console.info(`google_meet subject pages: ${pages.map((id) => `${id}=${meetFixture(id).provenance}`).join(' ')}`);
    expect(pages.map((id) => meetFixture(id).id)).toEqual(pages);
  });
});
