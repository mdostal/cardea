// J3.125: docs/first-meeting.md as a person follows it, on an empty home: its commands in their order,
// with the carrier, the calendar and the meeting played by fakes. What the person types is either an
// answer about their own receptionist or something the wizard has just said where to get.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { MINUTE } from '../meetings/store-rig.js';
import { slug } from '../store/fixtures.js';
import { freePorts } from '../support/fake-livekit.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  FIT_CRITERIA,
  FORWARD_NUMBER,
  MODEL_KEY,
  SLUG,
} from '../support/fake-providers.js';
import { scriptedPrompter } from '../wizard/support.js';
import {
  type AcceptanceHome,
  acceptanceHome,
  HEADLINE_MODEL,
  headline,
  invitation,
  person,
  throughTheMeeting,
} from './acceptance-rig.js';

const DOC = readFileSync(new URL('../../../../docs/first-meeting.md', import.meta.url), 'utf8');
/** The commands of its code blocks, in the order they are read. */
const COMMANDS = [...DOC.matchAll(/```sh\n([\s\S]*?)```/g)]
  .flatMap(([, block]) => (block ?? '').split('\n'))
  .filter((line) => line.trim() !== '');

const PICKED = '+14155550103';
const TYPED = {
  slug: SLUG,
  brand: 'Example Studio',
  blurb: 'Design consulting.',
  'where.skip': false,
  'where.models': 'hosted',
  'adapters.llm': 'llm.openai',
  'llm.openai.API_KEY': MODEL_KEY,
  'screening.fit_criteria': FIT_CRITERIA,
  'forward.number': FORWARD_NUMBER,
  // Enter skips the phone section (B6.6); the walk sets it up (PANT-3162).
  'phone.skip': false,
  'reach.phone': true,
  'reach.carrier': 'twilio',
  'numbers.twilio.ACCOUNT_SID': CARRIER_SID,
  'numbers.twilio.AUTH_TOKEN': CARRIER_TOKEN,
  'numbers.twilio.number_choice': 'search_and_buy',
  // "Buy a new number" asks for no number before the review (PANT-3162); it is picked from the list.
  'phone.number': PICKED,
  'phone.confirm': PICKED,
};

let h: AcceptanceHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('docs/first-meeting.md (J3.125)', () => {
  it('the first-meeting walk works as written', async () => {
    h = await acceptanceHome({ setUp: false, env: { CARDEA_PORT: String(await freePorts(1)) } });
    const home = h;
    // Nothing to export, no file to prepare: every line is a command of Cardea.
    for (const line of COMMANDS) expect(line).toMatch(/^cardea [a-z]/);
    expect(COMMANDS.join('\n')).not.toMatch(/_FILE|--answers|--settings|\$/);

    const secrets: { name: string; explained: string }[] = [];
    const atThePrompt = (command: string) => {
      const calendar = command.endsWith(' calendar');
      const prompter = scriptedPrompter(calendar ? home.calendars.replies(CALENDAR_ICS_FEED_ID) : TYPED);
      const { askSecret } = prompter;
      prompter.askSecret = async (field, ...rest) => {
        secrets.push({ name: field.name, explained: prompter.shown.join('\n') });
        return askSecret(field, ...rest);
      };
      return {
        ...person,
        collect: ((answers, scope) =>
          collectAnswers({
            registry: home.registry,
            prompter,
            answers,
            ...(scope === undefined ? {} : { scope }),
          })) as NonNullable<NonNullable<Parameters<typeof home.run>[1]>['collect']>,
      };
    };

    let meetingId = '';
    const left = [...COMMANDS];
    const next = async (expected: string) => {
      const line = left.shift() ?? '';
      expect(line).toContain(expected);
      const argv = line.replace('<meeting-id>', meetingId).split(' ').slice(1);
      const run = await home.run(argv, atThePrompt(line));
      expect(run.err, line).toBe('');
      expect(run.exitCode, line).toBe(0);
      return run.out;
    };

    await next('cardea init');
    await next('cardea doctor');
    await next('settings wizard studio calendar');
    const stored = await receptionistSettings(home.home, slug(SLUG));
    if (!stored.ok) throw new Error(stored.reason);
    const { auto_join, record_audio, joiners, trusted_organisers } = meetingsOf(
      stored.settings.document as SettingsDocument,
    );
    expect({ auto_join, record_audio, joiners, trusted_organisers }).toEqual({
      auto_join: 'anyone',
      record_audio: true,
      joiners: [],
      trusted_organisers: [],
    });
    await next('meetings.stance screen');
    await next('cardea start');
    await home.follow();

    const before = home.mark();
    home.calendars.serve(CALENDAR_ICS_FEED_ID, [invitation(home.in(3))]);
    home.clock.elapse(15_000);
    await home.quiet();
    await next('meetings sync');
    const listed = await next('meetings list');
    expect(listed).toContain('scheduled');
    expect(await home.states()).toEqual([['scheduled', 'unknown_organiser']]);
    meetingId = (await home.api('meetings.list', { slug: SLUG })).body.data.meetings[0].id;
    expect(listed).toContain(meetingId);
    await next('meetings approve');

    home.script(HEADLINE_MODEL);
    await home.pass(2 * MINUTE + 30_000);
    await throughTheMeeting(home, await home.attend('dial_in', before));
    expect(await next('meetings show')).toContain('ended');
    expect(await next('calls list')).toContain('meeting');
    expect(await next('messages list')).toContain('The proofs are ready.');

    // The organiser is trusted from now on, and the next one needs nobody.
    await next('meetings.trusted_organisers.add host@example.com');
    expect(left).toEqual([]);
    await headline(home, CALENDAR_ICS_FEED_ID, 'dial_in', invitation(home.in(6), { uid: 'event-0005@example.com' }));
    expect(home.tried()).toEqual({ dial_in: 2, browser: 0, hosted: 0 });

    // What was typed from elsewhere is a key, the carrier's account and a feed address, and the wizard
    // had said where each is found before it asked.
    expect(secrets.map(({ name }) => name)).toEqual([
      'numbers.twilio.ACCOUNT_SID',
      'numbers.twilio.AUTH_TOKEN',
      'llm.openai.API_KEY',
      'calendar.ics-feed.FEED_URL',
    ]);
    const says = [/twilio\.com/i, /twilio\.com/i, /platform\.openai\.com/, /secret address|private|iCal/i];
    for (const [i, { name, explained }] of secrets.entries()) expect(explained, name).toMatch(says[i] as RegExp);
  });
});
