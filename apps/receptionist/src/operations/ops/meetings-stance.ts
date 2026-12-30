// How Cardea is in a meeting (PANT-4301): listen only, take part, run the meeting, or decide for you.
//
// - `meetings.stance` chooses it for one coming or running meeting, or for the meetings of one of the operator's own
//   calendars. The receptionist's own choice is the setting `meetings.stance`, with `meetings.answer_to_name` beside
//   it. A meeting's own choice wins, then its calendar's, then the receptionist's.
// - A running meeting follows a new choice within seconds.
// - Only what makes it quieter goes straight through: listening only, and no answer to its name. Anything that lets
//   it speak more waits for a person's approval, as the setting does (D41).
// - The announcement that it takes notes and records is no part of the choice: it is said in every one of them.
import { z } from 'zod';
import { STANCE_SETTINGS } from '../../meetings/stance-choice.js';
import { CALENDAR_ID } from '../../settings/schema.js';
import { RefusedOperationError } from '../registry.js';
import type { MeetingStanceView, Operation } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { changedBy } from './meetings-chat.js';
import { byName } from './plain-words.js';
import { recordIdField } from './records.js';

const calendarField = z.string().regex(CALENDAR_ID, 'is not a calendar id');

const input = z
  .strictObject({
    slug: slugField,
    /** One coming or running meeting. */
    id: recordIdField.optional(),
    /** One of the operator's own calendars, from `meetings.yours.calendars`. */
    calendar: calendarField.optional(),
    stance: z.enum([...STANCE_SETTINGS, 'unset']).optional(),
    /** Only listening: whether it answers when it is spoken to by name. */
    answer_to_name: z.enum(['on', 'off', 'unset']).optional(),
  })
  .refine(({ id, calendar }) => (id === undefined) !== (calendar === undefined), {
    message: 'Name one meeting (id) or one calendar.',
  })
  .refine(({ stance, answer_to_name }) => stance !== undefined || answer_to_name !== undefined, {
    message: 'Give a stance (notes, meeting, host, auto, screen or unset), answer_to_name, or both.',
  });

const view = z.strictObject({
  id: z.string().optional(),
  stance: z.enum(STANCE_SETTINGS),
  /** `notes`: it was sent there just to take notes. */
  stance_from: z.enum(['meeting', 'calendar', 'notes', 'receptionist']),
  answer_to_name: z.boolean(),
  answer_to_name_from: z.enum(['meeting', 'calendar', 'receptionist']),
});
const output = z.strictObject({ meeting: view, changed: z.boolean() });

type Input = z.infer<typeof input>;

const shown = (one: MeetingStanceView): z.infer<typeof view> => ({
  ...(one.id === undefined ? {} : { id: one.id }),
  stance: one.stance,
  stance_from: one.stanceFrom,
  answer_to_name: one.answersToName,
  answer_to_name_from: one.answersFrom,
});

/** True when it can only say less than before. */
const onlyQuieter = ({ stance, answer_to_name }: Input): boolean =>
  (stance === undefined || stance === 'notes') && (answer_to_name === undefined || answer_to_name === 'off');

const STANCE_WORDS: Readonly<Record<NonNullable<Input['stance']>, string>> = {
  notes: 'only listen and take notes',
  meeting: 'take part',
  host: 'run the meeting',
  screen: 'screen the people there as on a call',
  auto: 'decide by itself whether to run the meeting or take part',
  unset: 'follow the usual choice again',
};
const NAME_WORDS = {
  on: 'answer when it is spoken to by name while it only listens',
  off: 'not answer to its name while it only listens',
  unset: 'follow the usual choice about answering to its name',
} as const;

/** Never the calendar's id: it is often an address of the operator. */
const described = ({ slug, id, stance, answer_to_name }: Input): string => {
  const where = id === undefined ? 'in the meetings of one of your calendars' : `in one meeting (${id})`;
  const what = [
    ...(stance === undefined ? [] : [STANCE_WORDS[stance]]),
    ...(answer_to_name === undefined ? [] : [NAME_WORDS[answer_to_name]]),
  ];
  return `Have ${slug} ${what.join(', and ')} ${where}.`;
};

/** Chooses how it is in one meeting, or in the meetings of one calendar. */
export const meetingsStanceOperation: Operation<typeof input, typeof output> = {
  name: 'meetings.stance',
  description:
    "Choose how the receptionist is in one coming or running meeting (id), or in the meetings of one of your own calendars (calendar): notes (listen only: it announces itself once, takes notes and says nothing else), meeting (take part), host (run the meeting), auto (decide for you), screen, or unset to follow the usual choice. answer_to_name on or off: whether it answers its name while it only listens. A meeting's own choice wins, then its calendar's, then the receptionist's meetings.stance setting. That it takes notes and records is always announced. Anything that lets it speak more waits for a person's approval.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: (given) => !onlyQuieter(given),
  approvalRequiredWhenLabel: 'stance other than notes, or answer_to_name other than off',
  approvalSummary: byName(described),
  confirm: { required: (given) => !onlyQuieter(given), describe: described, scriptable: onlyQuieter },
  async handler(ctx, { slug, id, calendar, stance, answer_to_name }) {
    const result = await meetingsOf(ctx).stance(
      ctx.home,
      slug,
      {
        owner: id === undefined ? { calendar: calendar as string } : { meetingId: id },
        ...(stance === undefined ? {} : { stance }),
        ...(answer_to_name === undefined ? {} : { answersToName: answer_to_name }),
      },
      changedBy(ctx),
    );
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { meeting: shown(result.view), changed: result.changed };
  },
};

const statusInput = z
  .strictObject({ slug: slugField, id: recordIdField.optional(), calendar: calendarField.optional() })
  .refine(({ id, calendar }) => id === undefined || calendar === undefined, {
    message: 'Name one meeting (id) or one calendar, not both.',
  });
const statusOutput = z.strictObject({ meeting: view });

/** How it is in one meeting, in the meetings of one calendar, or in any other, and who chose that. */
export const meetingsStanceStatusOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'meetings.stance.status',
  description:
    "How the receptionist is in one meeting (id), in the meetings of one of your own calendars (calendar), or, with neither, in any other meeting: the stance, whether it answers its name while it only listens, and whether each comes from the meeting's own choice, the calendar's, being sent just to take notes, or the receptionist's settings.",
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id, calendar }) {
    const owner = id !== undefined ? { meetingId: id } : calendar !== undefined ? { calendar } : undefined;
    const result = await meetingsOf(ctx).stanceStatus(ctx.home, slug, owner);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { meeting: shown(result.view) };
  },
};
