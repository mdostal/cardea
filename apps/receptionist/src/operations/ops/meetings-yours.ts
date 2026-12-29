// The operator's own calendars on the Meetings page (PANT-3758): which are shown, the coming meetings on them,
// and sending an assistant to one.
//
// - A calendar's name, a title and an organiser are the operator's private data. They come back only from the two
//   reading operations, which need `read_sensitive`, and only under `untrusted`.
// - Sending is deciding which meetings are joined, so it is confirmed exactly as `meetings.join` and
//   `meetings.approve` are, and an AI client may send only where `meetings.ai_clients_may_join` is true.
// - Taking an assistant back out is the operator's, as `meetings.leave` and `meetings.decline` are: not an MCP
//   tool (src/control/exclusions.ts).
// - Making a busy calendar no longer count offers more of the operator's time: that waits for a person's approval,
//   as the rest of the calendar policy does.
import { z } from 'zod';
import { MeetingPlatformSchema } from '../../contracts/meeting.js';
import { untrusted } from '../../control/untrusted.js';
import type { YourCalendars } from '../../core/your-calendars.js';
import { MEETING_STORE_STATES } from '../../meetings/store.js';
import { readCalendarPolicy } from '../../policy/index.js';
import { CALENDAR_ID, YOUR_CALENDARS_MAX } from '../../settings/schema.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { acted, actionOutput, assertMcpMayJoin, changedBy, readyPreview } from './meetings.js';
import { byName } from './plain-words.js';
import { recordIdField } from './records.js';

const yoursOf = (ctx: OperationContext): YourCalendars => {
  if (ctx.services.yourCalendars === undefined) {
    throw new RefusedOperationError('Your calendars are not available in this build.');
  }
  return ctx.services.yourCalendars;
};

const problemField = z
  .strictObject({ code: z.enum(['not_connected', 'not_allowed', 'not_read']), says: z.string(), fix: z.string() })
  .nullable();
const outside = () => untrusted(z.string(), { source: 'party' });

const slugInput = z.strictObject({ slug: slugField });
const calendarsOutput = z.strictObject({
  receptionist: z.string(),
  /** Why the account's calendars cannot be listed, and the way to fix it; those already chosen are listed still. */
  problem: problemField,
  calendars: z.array(
    z.strictObject({
      /** The calendar's id, for `meetings.yours.choose`; often an address of the operator. */
      id: z.string(),
      name: outside().nullable(),
      shown: z.boolean(),
      busy: z.boolean(),
    }),
  ),
});

/** The calendars the connected account can see. */
export const meetingsYoursCalendarsOperation: Operation<typeof slugInput, typeof calendarsOutput> = {
  name: 'meetings.yours.calendars',
  description:
    'List your own calendars that the connected Google account can see: which ones are shown with your meetings, and which count as busy when times are offered. Their names come back under untrusted.',
  input: slugInput,
  output: calendarsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    return { receptionist: slug, ...(await yoursOf(ctx).calendars(ctx.home, slug)) };
  },
};

const listOutput = z.strictObject({
  receptionist: z.string(),
  /** How many calendars are chosen; with none there is nothing to list. */
  chosen: z.number().int().min(0),
  /** How many of them could not be read, or only in part. */
  unread: z.number().int().min(0),
  problem: problemField,
  meetings: z.array(
    z.strictObject({
      id: z.string(),
      starts_at: z.string(),
      ends_at: z.string(),
      platform: MeetingPlatformSchema,
      /** Why the receptionist cannot be sent to it, such as a Zoom link with no way in; null when it can. */
      blocked: z.string().nullable(),
      /** What is planned for it or was done, or null: then nobody goes. */
      planned: z.strictObject({ id: z.string(), state: z.enum(MEETING_STORE_STATES) }).nullable(),
      title: outside().nullable(),
      organiser: outside().nullable(),
      /** The calendars it is on, by name. */
      calendar: outside(),
    }),
  ),
});

/** The coming meetings of the chosen calendars, read live. */
export const meetingsYoursListOperation: Operation<typeof slugInput, typeof listOutput> = {
  name: 'meetings.yours.list',
  description:
    'List the meetings with a video link on your own chosen calendars in the next seven days, each once, whether an assistant is going, and why one cannot be sent. They are read live and nothing of them is stored. Title, organiser and calendar name come back under untrusted.',
  input: slugInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    const { meetings, ...rest } = await yoursOf(ctx).meetings(ctx.home, slug);
    return {
      receptionist: slug,
      ...rest,
      meetings: meetings.map((one) => ({
        id: one.id,
        starts_at: one.startsAt,
        ends_at: one.endsAt,
        platform: one.platform,
        blocked: one.blocked,
        planned: one.meeting,
        title: one.title === '' ? null : one.title,
        organiser: one.organiser,
        calendar: one.calendars.join(', '),
      })),
    };
  },
};

const sendInput = z.strictObject({
  slug: slugField,
  /** From `meetings.yours.list`. */
  id: z.string().regex(/^[A-Za-z0-9_-]{32}$/, 'is the id of a meeting from meetings.yours.list'),
});

/** Sends the receptionist's assistant to one meeting of the operator's own calendars. */
export const meetingsYoursSendOperation: Operation<typeof sendInput, typeof actionOutput> = {
  name: 'meetings.yours.send',
  description:
    'Send the receptionist to one meeting of your own calendars: it joins at the start, as if it had been invited, and follows the meeting when it moves or is cancelled. Asking again changes nothing. The limits on joining still apply.',
  input: sendInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug }) => `Have ${slug} join this meeting of yours at its start. It never claims to be a person.`,
    preview: (ctx, { slug }) => readyPreview(ctx, slug),
    scriptable: true,
  },
  async handler(ctx, { slug, id }) {
    await assertMcpMayJoin(ctx, slug);
    return acted(await yoursOf(ctx).send(ctx.home, slug, id, changedBy(ctx)));
  },
};

const unsendInput = z.strictObject({ slug: slugField, id: recordIdField });

/** Takes the assistant back out of a meeting it has not gone into yet. */
export const meetingsYoursUnsendOperation: Operation<typeof unsendInput, typeof actionOutput> = {
  name: 'meetings.yours.unsend',
  description:
    'Take the receptionist back out of a coming meeting, by its meeting id. It does not join, its link is deleted, and nobody is told. It can be sent again.',
  input: unsendInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    return acted(await yoursOf(ctx).unsend(ctx.home, slug, id, by));
  },
};

const calendarIds = z
  .array(z.string().regex(CALENDAR_ID, 'is not a calendar id'))
  .max(YOUR_CALENDARS_MAX, `at most ${YOUR_CALENDARS_MAX} calendars`)
  .refine((ids) => new Set(ids).size === ids.length, 'names a calendar twice');
const chooseInput = z.strictObject({
  slug: slugField,
  /** The calendars whose meetings are shown; none stops reading them. */
  show: calendarIds,
  /** The calendars that count as busy when times are offered; left out, they stay as they are. */
  busy: calendarIds.optional(),
});
const chooseOutput = z.strictObject({
  receptionist: z.string(),
  changed: z.boolean(),
  shown: z.number().int().min(0),
});

const calendars = (n: number): string => (n === 0 ? 'none' : n === 1 ? '1 calendar' : `${n} calendars`);
/** Counts only: an id is often an address of the operator. */
const chooseText = ({ slug, show, busy }: z.infer<typeof chooseInput>): string =>
  [
    `Your own calendars shown with ${slug}: ${calendars(show.length)}.`,
    ...(busy === undefined
      ? []
      : [
          `Counted as busy when it offers times: ${calendars(busy.length)}.`,
          ...(busy.length > 0 ? ['Where no booking hours are set, it offers Monday to Friday, 09:00 to 17:00.'] : []),
        ]),
    'Callers never hear what is on them.',
  ].join(' ');

/** True when a calendar that counts as busy now is left out: more of the operator's time would be offered. */
const freesTimes = (home: OperationContext['home'], slug: string, busy: readonly string[] | undefined): boolean =>
  busy !== undefined && (readCalendarPolicy(home, slug)?.policy.busy_calendars ?? []).some((id) => !busy.includes(id));

/** Which calendars are shown, and which count as busy. */
export const meetingsYoursChooseOperation: Operation<typeof chooseInput, typeof chooseOutput> = {
  name: 'meetings.yours.choose',
  description:
    'Choose which of your own calendars are shown with your meetings and, with busy, which count as busy when times are offered. Callers only ever learn free times. No longer counting one as busy waits for a person to approve it.',
  input: chooseInput,
  output: chooseOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: ({ slug, busy }, check) => check === undefined || freesTimes(check.home, slug, busy),
  approvalRequiredWhenLabel: 'busy leaves out a calendar that counts as busy now',
  approvalSummary: byName(chooseText),
  confirm: { required: () => true, describe: chooseText, scriptable: true },
  async handler(ctx, { slug, show, busy }) {
    const result = await yoursOf(ctx).choose(
      ctx.home,
      slug,
      { show, ...(busy === undefined ? {} : { busy }) },
      { ...changedBy(ctx), ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }) },
    );
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { receptionist: slug, changed: result.changed, shown: show.length };
  },
};

export const MEETINGS_YOURS_OPERATIONS = [
  meetingsYoursCalendarsOperation,
  meetingsYoursListOperation,
  meetingsYoursSendOperation,
  meetingsYoursUnsendOperation,
  meetingsYoursChooseOperation,
] as const;
