// S16.50, S16.51 (PANT-3285): the opening of a meeting is short. It says who it is once, that it is an AI and that
// it takes notes, and asks how it can help. Whoever comes later hears one line, with the notes in it.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingSpeakingName } from '../../src/character/meeting-name.js';
import { helloOf, meetingAnnouncement, meetingOpening } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, NOTES_ONLY, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const COMPANY = 'Example Studio';
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const times = (text: string, part: string) => text.split(part).length - 1;

describe('a short opening (PANT-3285)', () => {
  it('S16.50 is at most 35 words, in its own name, and says AI and notes', async () => {
    h = await behaviourHome({
      settings: { 'meetings.display_name': 'Robin (AI assistant)' },
      decisions: [talk('Hello.')],
    });
    await h.arrive();
    const [opening = ''] = h.spoken();
    expect(words(opening), opening).toBeLessThanOrEqual(35);
    expect(opening).toContain(`Hello, this is Robin with ${COMPANY}.`);
    expect(opening).toContain('I take notes.');
    expect(opening).toContain('"stop recording"');
    expect(times(opening, COMPANY)).toBe(1);
    expect(opening).toMatch(/\?$/);
    await h.leave();
  });

  it('S16.50 without a name of its own, the company is still said once, with and without audio', () => {
    const names = { receptionistName: COMPANY, answersFor: COMPANY };
    for (const audio of [false, true]) {
      for (const asks of [true, false]) {
        for (const about of [{}, { title: 'Book cover review' }, { title: 'A very long title of a meeting' }]) {
          for (const stance of ['host', 'meeting'] as const) {
            const opening = meetingOpening({ ...names, about }, { notes: true, audio }, asks, stance);
            expect(words(opening), opening).toBeLessThanOrEqual(35);
            expect(times(opening, COMPANY), opening).toBe(1);
            expect(opening).toContain('Hello, this is ');
            expect(opening).toContain('I take notes');
          }
        }
      }
    }
  });

  it('does not read the purpose out after the own opening line, nor ask a second question', () => {
    const about = { purpose: 'to help people who want a book cover: hear what they need' };
    const names = { receptionistName: 'Robin', answersFor: COMPANY, about };
    const asking = meetingOpening(
      { ...names, openingLine: 'Hi, I am Robin. What can I do?' },
      NOTES_ONLY,
      true,
      'host',
    );
    expect(asking).toBe('Hi, I am Robin. What can I do? I take notes. Say "stop recording" and I stop.');
    const telling = meetingOpening({ ...names, openingLine: 'Hi, I am Robin.' }, NOTES_ONLY, true, 'host');
    expect(telling).toMatch(/I stop\. How can I help\?$/);
  });

  it('S16.51 somebody who comes after the opening hears one line, with the notes in it', async () => {
    h = await behaviourHome({
      settings: { 'meetings.display_name': 'Robin (AI assistant)' },
      decisions: [talk('Hello, Riley.')],
    });
    await h.arrive();
    await h.say('Hello, this is the cover review.');
    await h.pass(30_000);
    const before = h.spoken().length;
    h.media().signal('participant_joined');
    await h.pass(15_000);
    const later = h.spoken().slice(before);
    // The welcome of PANT-2806 and the notice, in one go.
    const notice = meetingAnnouncement({ receptionistName: 'Robin', answersFor: COMPANY }, NOTES_ONLY);
    expect(later).toEqual([`Welcome to everyone who just joined. ${notice}`]);
    expect(later[0]).toContain('I take notes.');
    expect(later[0]).toContain('Hello, this is ');
    expect(later[0]).not.toContain('?');
    await h.leave();
  });

  it('says to a late arrival who speaks and what is kept, never the joke or the question of the opening', () => {
    const hello = (openingLine?: string) =>
      helloOf({
        receptionistName: 'Robin',
        answersFor: COMPANY,
        ...(openingLine === undefined ? {} : { openingLine }),
      });
    expect(hello(`Hey! I'm {name} from {answers_for}! I brought snacks. Who do we have here?`)).toBe(
      `Hey! I'm Robin from ${COMPANY}!`,
    );
    expect(hello('Welcome in. What are we doing today?')).toBeUndefined();
    expect(hello()).toBeUndefined();
  });

  it('speaks in the display name only where its own name is the company', () => {
    const of = (name: string, displayName?: string) =>
      meetingSpeakingName(name, undefined, { answersFor: COMPANY, displayName });
    expect(of(COMPANY, 'Robin (AI assistant)')).toBe('Robin');
    expect(of(COMPANY)).toBe(COMPANY);
    expect(of('Sam', 'Robin')).toBe('Sam');
  });
});
