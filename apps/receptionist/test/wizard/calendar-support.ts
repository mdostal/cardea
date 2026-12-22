// A receptionist with a fake calendar server and a person at the terminal, for the calendar wizard
// tests: the real program, operations and setup services; only the prompt and the server are played.
import type { AdapterDescriptor } from '@cardea/conversation';
import { CALENDAR_CALDAV_ID, calendarCaldavDescriptor } from '../../src/adapters/calendar/caldav/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/index.js';
import { CALENDAR_ICS_FEED_ID, calendarIcsFeedDescriptor } from '../../src/adapters/calendar/ics-feed/index.js';
import { CALENDAR_CHOICE_FIELD } from '../../src/contracts/calendar.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { type FakeCalendarServer, startFakeCalendarServer } from '../support/fake-calendar.js';
import { plainAnswers, request, type SetupHome, secretsEnv, setupHome } from './setup-support.js';
import { type ScriptedPrompter, scriptedPrompter } from './support.js';

export const SLUG = 'studio';
export const DESK = 'desk@example.com';
export const CALENDAR_WIZARD = ['settings', 'wizard', SLUG, 'calendar'];
/** Where the feed address is kept in `secrets.env`, and the only place it may be. */
export const FEED_FIELD = `${CALENDAR_ICS_FEED_ID}.FEED_URL`;

export type Replies = Record<string, string | boolean | (string | boolean)[]>;

export interface CalendarRig {
  setup: SetupHome;
  server: FakeCalendarServer;
  /** What `secrets.env` held each time the calendar was read. */
  secretsAtRead: string[];
  /** Runs a command with a person at the terminal who gives `replies`; `confirm` answers the yes/no questions in turn. */
  atTerminal(
    argv: string[],
    replies: Replies,
    confirm?: boolean | boolean[],
    /** Sees the lines the wizard says, as it says them. */
    onSay?: (lines: readonly string[]) => void,
  ): Promise<{ out: string; err: string; code: number; prompter: ScriptedPrompter; questions: string[] }>;
  close(): Promise<void>;
}

/** A home with the receptionist `studio` and no calendar yet, and an empty calendar to read. */
export async function calendarRig(extra: readonly AdapterDescriptor<string>[] = []): Promise<CalendarRig> {
  const server = await startFakeCalendarServer();
  const secretsAtRead: string[] = [];
  const fetchImpl: FetchLike = (input, init) => {
    secretsAtRead.push(secretsEnv(setup.home));
    return server.fetchImpl(input, init);
  };
  const setup = setupHome([
    calendarIcsFeedDescriptor({ fetchImpl }),
    calendarCaldavDescriptor({ fetchImpl }),
    ...extra,
  ]);
  const made = await setup.services.initInstance(setup.home, request(plainAnswers(SLUG)));
  if (!made.ok) throw new Error(made.reason);
  return {
    setup,
    server,
    secretsAtRead,
    async atTerminal(argv, replies, confirm = true, onSay) {
      const prompter = scriptedPrompter(replies);
      const { say } = prompter;
      prompter.say = (lines) => {
        say(lines);
        onSay?.(lines);
      };
      const questions: string[] = [];
      const answers = Array.isArray(confirm) ? [...confirm] : undefined;
      prompter.confirm = async (question) => {
        questions.push(question);
        return answers === undefined ? confirm === true : (answers.shift() ?? false);
      };
      const run = await setup.run(argv, (given, scope) =>
        collectAnswers({
          registry: setup.mechanism.registry,
          prompter,
          answers: given,
          ...(scope ? { scope } : {}),
        }),
      );
      return { ...run, prompter, questions };
    },
    close: () => server.close(),
  };
}

/** What a person types to use the fake calendar and have `DESK` invited. */
/**
 * A calendar ticked on the integrations checklist, and yes to joining meetings from it (PANT-3161): a
 * new phone receptionist answers no by default and is not asked about invitations.
 */
export const MEETINGS_YES: Replies = { 'integrations.calendar': true, 'meetings.join': true };

export const feedReplies = (url: string): Replies => ({
  ...MEETINGS_YES,
  'adapters.calendar': CALENDAR_ICS_FEED_ID,
  [FEED_FIELD]: url,
  'meetings.invite_address': DESK,
});

/** A field of the CalDAV step, under its key in the answers. */
export const caldavField = (name: string): string => `${CALENDAR_CALDAV_ID}.${name}`;

export interface CaldavTyped {
  server: string;
  username: string;
  password: string;
  /** What the person picks from the list the server gives. */
  calendar: string;
}

/** What a person types to use one calendar of a CalDAV account and have `DESK` invited. */
export const caldavReplies = ({ server, username, password, calendar }: CaldavTyped): Replies => ({
  ...MEETINGS_YES,
  'adapters.calendar': CALENDAR_CALDAV_ID,
  [caldavField('server')]: server,
  [caldavField('USERNAME')]: username,
  [caldavField('PASSWORD')]: password,
  [CALENDAR_CHOICE_FIELD]: calendar,
  'meetings.invite_address': DESK,
});
