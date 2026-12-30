// Where the full notes of meetings go (PANT-4251, s42-notes-to-me), on the CLI, the operator API and MCP alike (D27):
//
//   meetings.notes_to.show  the destination, the connections one can be chosen from, and how many were not sent
//   meetings.notes_to.set   the operator's own mailbox, an operator_only channel, or off
//
// The notes hold what people said, so choosing or changing the destination is protected (D41): over the API and MCP
// it waits for a person's approval, and at the terminal a person confirms it. Turning it off goes straight through.
// Both need install authority: the notes of every receptionist here go to the one destination (D10).
import { z } from 'zod';
import {
  briefDestinationProblem,
  briefDestinations,
  type DailyBriefDestination,
  dailyBriefDestination,
  withBriefStore,
} from '../../brief/daily.js';
import { notesNotSent, readNotesTo, writeNotesTo } from '../../meetings/notes-to.js';
import { parseSlug } from '../../store/slug.js';
import { ForbiddenOperationError, OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { byName, connectionName } from './plain-words.js';

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const destinationOutput = z.strictObject({
  kind: z.enum(['email', 'channel']),
  receptionist: z.string(),
  connection: z.string(),
});

const showInput = z.strictObject({});
const showOutput = z.strictObject({
  /** False until a destination is chosen: then only the notice with a link is sent. */
  on: z.boolean(),
  destination: destinationOutput.nullable(),
  /** When notes were last turned on; meetings that were over before are not sent. */
  since: z.string().nullable(),
  /** The connections here that a destination can be. */
  choices: z.array(destinationOutput),
  /** Meetings whose notes could not be sent. */
  not_sent: z.number().int().min(0),
});

export const meetingsNotesToShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'meetings.notes_to.show',
  description:
    'Show where the full notes of meetings are sent (the operator’s own mailbox, an operator_only channel, or nowhere), which connections can be chosen, and how many meetings’ notes could not be sent. Sends nothing.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'meetings.notes_to.show');
    const config = await withBriefStore(ctx.home, readNotesTo);
    const slugs = (await ctx.services.listReceptionists(ctx.home)).flatMap((row) => {
      const parsed = parseSlug(row.slug);
      return parsed.ok ? [parsed.slug] : [];
    });
    return {
      on: config.destination !== null,
      destination: config.destination,
      since: config.since,
      choices: await briefDestinations(ctx.home),
      not_sent: await notesNotSent(ctx.home, slugs),
    };
  },
};

const setInput = z
  .strictObject({
    /** email: the receptionist's Gmail connection to its own mailbox; channel: an operator_only channel; off. */
    to: z.enum(['email', 'channel', 'off']),
    receptionist: z.string().max(32).optional(),
    /** The connection key, as cardea channels list prints it (channel.gmail, channel.slack:ops). */
    connection: z.string().max(96).optional(),
  })
  .superRefine((given, ctx) => {
    if (given.to === 'off') {
      if (given.receptionist !== undefined || given.connection !== undefined)
        ctx.addIssue({ code: 'custom', message: 'receptionist and connection go with to email or channel' });
    } else if (!dailyBriefDestination.safeParse(destinationOf(given)).success)
      ctx.addIssue({ code: 'custom', message: 'to email or channel needs a receptionist slug and a connection key' });
  });
type SetInput = z.infer<typeof setInput>;
const setOutput = z.strictObject({ on: z.boolean(), destination: destinationOutput.nullable() });

const destinationOf = (given: SetInput): DailyBriefDestination | null =>
  given.to === 'off'
    ? null
    : { kind: given.to, receptionist: given.receptionist ?? '', connection: given.connection ?? '' };

const described = (given: SetInput): string =>
  given.to === 'off'
    ? 'Stop sending the full notes of meetings.'
    : `Send the full notes of every meeting ${given.to === 'email' ? 'by email to its own mailbox' : 'as a message'}, through the ${connectionName(given.connection ?? '')} connection of ${given.receptionist ?? ''}.`;

export const meetingsNotesToSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'meetings.notes_to.set',
  description:
    "Choose where the full notes of meetings go: to email (through a receptionist's Gmail connection, to its own mailbox only), to channel (an operator_only channel), or off. They go to the operator only, never to a guest. Choosing or changing the destination waits for a person's approval.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  // A signed-in browser has no `admin`: choosing waits for an approval anyway, and off only narrows.
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: (given) => given.to !== 'off',
  approvalRequiredWhenLabel: 'choosing or changing the destination',
  approvalSummary: byName(described, 'receptionist'),
  async precheck(check, given) {
    const destination = destinationOf(given);
    return destination ? briefDestinationProblem(check.home, destination) : undefined;
  },
  confirm: {
    required: (given) => given.to !== 'off',
    describe: described,
    scriptable: (given) => given.to === 'off',
  },
  async handler(ctx, given) {
    requireInstallAuthority(ctx, 'meetings.notes_to.set');
    const destination = destinationOf(given);
    if (destination) {
      const problem = await briefDestinationProblem(ctx.home, destination);
      if (problem !== undefined) throw new OperationError(problem);
    }
    await withBriefStore(ctx.home, (store) => writeNotesTo(store, destination, Date.now()));
    return { on: destination !== null, destination };
  },
};

export const MEETING_NOTES_TO_OPERATIONS = [meetingsNotesToShowOperation, meetingsNotesToSetOperation] as const;
