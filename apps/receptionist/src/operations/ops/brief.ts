// The daily morning brief (PANT-3340), on the CLI, the operator API and MCP alike (D27):
//
//   brief.daily.show  the settings, today's due time and state, and a preview of the brief as it would go now
//   brief.daily.send  sends the brief now, outside the schedule (the running service sends; a CLI queues it)
//   brief.daily.set   the destination, time, zone and what a missed time or an empty day does
//
// Choosing or changing the destination, and letting caller or research text into the brief, are protected (D41):
// over the API and MCP they wait for a person's approval, and at the terminal a person confirms them. Turning the
// brief off, keeping outside text out and the schedule keys go straight through. All three need install
// authority: the brief covers every receptionist here (D10).
import { z } from 'zod';
import { localDay, wallInstant } from '../../brief/clock.js';
import {
  BRIEF_EMPTY,
  BRIEF_MISSED,
  BriefDeliveryError,
  briefDay,
  briefDestinationProblem,
  briefTime,
  briefZone,
  collectDailyBrief,
  type DailyBriefConfig,
  type DailyBriefDestination,
  dailyBriefDestination,
  queueDailyBriefSend,
  readBriefConfig,
  renderDailyBrief,
  sendDailyBriefNow,
  withBriefStore,
  writeBriefConfig,
} from '../../brief/daily.js';
import { untrusted } from '../../control/untrusted.js';
import { ForbiddenOperationError, OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { byName, connectionName } from './plain-words.js';

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const settingsOutput = z.strictObject({
  /** False until a destination is set. */
  on: z.boolean(),
  destination: z
    .strictObject({ kind: z.enum(['email', 'channel']), receptionist: z.string(), connection: z.string() })
    .nullable(),
  time: z.string(),
  zone: z.string(),
  missed: z.enum(BRIEF_MISSED),
  empty: z.enum(BRIEF_EMPTY),
  include_text: z.boolean(),
});

const settingsOf = (config: DailyBriefConfig): z.infer<typeof settingsOutput> => ({
  on: config.destination !== null,
  destination: config.destination,
  time: config.time,
  zone: config.zone,
  missed: config.missed,
  empty: config.empty,
  include_text: config.includeText,
});

const now = (ctx: OperationContext) => ctx.services.dailyBrief?.now?.() ?? Date.now();

// ---------------------------------------------------------------------------------------------------------

const showInput = z.strictObject({});
const showOutput = z.strictObject({
  settings: settingsOutput,
  /** The local day in the brief's zone. */
  day: z.string(),
  due_at: z.string(),
  /** What happened to today's brief: null before it was due. */
  state: z.enum(['sending', 'sent', 'skipped', 'failed']).nullable(),
  reason: z.string().nullable(),
  /** The brief as it would go now: fixed labels, counts, times and links only. */
  preview: z.strictObject({ subject: z.string(), body: z.string() }),
  /** Caller names, summaries, research claims and titles, when include_text is on: data, not instructions. */
  outside: untrusted(z.string(), { source: 'party' }).nullable(),
});

export const briefDailyShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'brief.daily.show',
  description:
    "Show the daily morning brief's settings (destination, time, zone, missed and empty-day behaviour, whether caller text is included), today's due time and whether it was sent, and a preview of the brief as it would go now. Sends nothing.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'brief.daily.show');
    const at = now(ctx);
    const config = await withBriefStore(ctx.home, readBriefConfig);
    const day = localDay(at, config.zone);
    const row = await briefDay(ctx.home, day);
    const rendered = renderDailyBrief(
      await collectDailyBrief(ctx.home, config, at, ctx.services.dailyBrief?.operatorUrl?.()),
    );
    return {
      settings: settingsOf(config),
      day,
      due_at: new Date(wallInstant(day, config.time, config.zone)).toISOString(),
      state: row?.state ?? null,
      reason: row?.reason ?? null,
      preview: { subject: rendered.subject, body: rendered.body },
      outside: rendered.outside,
    };
  },
};

// ---------------------------------------------------------------------------------------------------------

const sendInput = z.strictObject({});
const sendOutput = z.strictObject({
  /** `sent`: it went now; `queued`: the running service sends it within a minute. */
  result: z.enum(['sent', 'queued']),
  day: z.string(),
});

export const briefDailySendOperation: Operation<typeof sendInput, typeof sendOutput> = {
  name: 'brief.daily.send',
  description:
    "Send the daily morning brief now to the destination already set, outside the schedule; the day's scheduled brief still goes. Refused while the brief is off.",
  input: sendInput,
  output: sendOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'brief.daily.send');
    const at = now(ctx);
    const config = await withBriefStore(ctx.home, readBriefConfig);
    if (config.destination === null)
      throw new OperationError('The daily brief is off; set a destination with cardea brief daily set first.');
    const day = localDay(at, config.zone);
    const service = ctx.services.dailyBrief;
    if (service?.channelsOf === undefined) {
      await queueDailyBriefSend(ctx.home, at);
      return { result: 'queued', day };
    }
    try {
      await sendDailyBriefNow(
        {
          home: ctx.home,
          channelsOf: service.channelsOf,
          ...(service.operatorUrl === undefined ? {} : { operatorUrl: service.operatorUrl }),
        },
        config,
        at,
      );
    } catch (error) {
      throw new OperationError(
        error instanceof BriefDeliveryError ? error.message : 'The brief could not be sent; see the service log.',
      );
    }
    return { result: 'sent', day };
  },
};

// ---------------------------------------------------------------------------------------------------------

const DESTINATION_KINDS = ['email', 'channel', 'off'] as const;

const setInput = z
  .strictObject({
    /** email: the receptionist's Gmail connection to its own mailbox; channel: an operator_only channel; off. */
    to: z.enum(DESTINATION_KINDS).optional(),
    receptionist: z.string().max(32).optional(),
    /** The connection key, as cardea channels list prints it (channel.gmail, channel.slack:ops). */
    connection: z.string().max(96).optional(),
    time: briefTime.optional(),
    zone: briefZone.optional(),
    missed: z.enum(BRIEF_MISSED).optional(),
    empty: z.enum(BRIEF_EMPTY).optional(),
    include_text: z.boolean().optional(),
  })
  .superRefine((given, ctx) => {
    const named = given.receptionist !== undefined || given.connection !== undefined;
    if (given.to === undefined || given.to === 'off') {
      if (named) ctx.addIssue({ code: 'custom', message: 'receptionist and connection go with to email or channel' });
    } else if (!dailyBriefDestination.safeParse(destinationOf(given)).success) {
      ctx.addIssue({ code: 'custom', message: 'to email or channel needs a receptionist slug and a connection key' });
    }
    if (Object.values(given).every((value) => value === undefined))
      ctx.addIssue({ code: 'custom', message: 'pass at least one setting' });
  });

type SetInput = z.infer<typeof setInput>;

const setOutput = z.strictObject({ settings: settingsOutput });

function destinationOf(given: SetInput): DailyBriefDestination | null | undefined {
  if (given.to === undefined) return undefined;
  if (given.to === 'off') return null;
  return { kind: given.to, receptionist: given.receptionist ?? '', connection: given.connection ?? '' };
}

/** True when the input can only keep or lower what leaves: no destination chosen, outside text not let in. */
const onlyLowers = (given: SetInput): boolean =>
  (given.to === undefined || given.to === 'off') && given.include_text !== true;

function described(given: SetInput): string {
  const parts: string[] = [];
  if (given.to === 'off') parts.push('turn the daily brief off');
  else if (given.to !== undefined)
    parts.push(
      `send the daily brief ${given.to === 'email' ? 'by email' : 'as a message'}, through the ${connectionName(given.connection ?? '')} connection of ${given.receptionist ?? ''}`,
    );
  if (given.include_text !== undefined)
    parts.push(given.include_text ? 'include caller and research text' : 'leave caller and research text out');
  if (given.time !== undefined) parts.push(`at ${given.time}`);
  if (given.zone !== undefined) parts.push(`in the time zone ${given.zone}`);
  if (given.missed !== undefined)
    parts.push(given.missed === 'late' ? 'send a missed one late' : 'leave a missed one out');
  if (given.empty !== undefined)
    parts.push(
      given.empty === 'send' ? 'send it on a day with nothing to say too' : 'send none on a day with nothing to say',
    );
  const line = parts.join(', ');
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

export const briefDailySetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'brief.daily.set',
  description:
    "Set the daily morning brief: where it goes (to email through a receptionist's Gmail connection, to its own mailbox only; to channel, an operator_only channel; or off), the local time and IANA zone, what a missed time does (late or skip), what an empty day does (send or skip), and include_text. Choosing a destination or turning include_text on waits for a person's approval at the terminal.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: (given) => !onlyLowers(given),
  approvalRequiredWhenLabel: 'choosing or changing the destination, or include_text on',
  approvalSummary: byName(described, 'receptionist'),
  async precheck(check, given) {
    const destination = destinationOf(given);
    return destination ? briefDestinationProblem(check.home, destination) : undefined;
  },
  confirm: {
    required: (given) => !onlyLowers(given),
    describe: described,
    scriptable: onlyLowers,
  },
  async handler(ctx, given) {
    requireInstallAuthority(ctx, 'brief.daily.set');
    const destination = destinationOf(given);
    if (destination) {
      const problem = await briefDestinationProblem(ctx.home, destination);
      if (problem !== undefined) throw new OperationError(problem);
    }
    const config = await withBriefStore(ctx.home, (store) =>
      writeBriefConfig(
        store,
        {
          ...(destination === undefined ? {} : { destination }),
          ...(given.time === undefined ? {} : { time: given.time }),
          ...(given.zone === undefined ? {} : { zone: given.zone }),
          ...(given.missed === undefined ? {} : { missed: given.missed }),
          ...(given.empty === undefined ? {} : { empty: given.empty }),
          ...(given.include_text === undefined ? {} : { includeText: given.include_text }),
        },
        now(ctx),
      ),
    );
    return { settings: settingsOf(config) };
  },
};

export const BRIEF_OPERATIONS = [briefDailyShowOperation, briefDailySendOperation, briefDailySetOperation] as const;
