// Live calls and conversation events (ui-event-store-ops). `calls.live.list` needs only `read`:
// session ids, channel, runtime, takeover mode, recording state and controls are not caller text;
// the caller label is, so it is withheld without `read_sensitive` and returned as marked untrusted
// data with it. `calls.events` returns what was said, so it needs `read_sensitive`; every piece of
// event text comes back only as marked untrusted data, grouped by its source. A live session is
// read from the live journal, a finished call from its record; `wait_ms` makes the read a long poll.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import type { LiveCallsAccess } from '../../events/live-calls.js';
import { type CallEvent, markStored } from '../../events/sqlite-event-store.js';
import { EVENT_UNTRUSTED_SOURCES, type UntrustedSource } from '../../events/types.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

/** The longest a `calls.events` long poll waits, in milliseconds. */
export const EVENTS_WAIT_MAX_MS = 20_000;

async function liveCallsOf(ctx: OperationContext, slug: Parameters<OperationContext['services']['callRecords']>[1]) {
  return ctx.services.liveCalls ? ctx.services.liveCalls(ctx.home, slug) : undefined;
}

const liveInput = z.strictObject({ slug: slugField });
const liveOutput = z.strictObject({
  sessions: z.array(
    z.strictObject({
      session_id: z.string(),
      started_at: z.string(),
      channel: z.strictObject({ id: z.string(), kind: z.enum(['message', 'live']) }),
      runtime_id: z.string().nullable(),
      takeover_mode: z.enum(['model', 'operator']),
      recording_state: z.enum(['recording', 'stopped']),
      /** `transcript_only` when no audio is recorded; null when not known. */
      recording_mode: z.enum(['audio', 'transcript_only']).nullable(),
      controls: z.array(z.string()),
      /** Where `calls.live.forward` puts this call when it names no target: an id and its label, never a number. */
      forward_target: z.strictObject({ id: z.string(), label: z.string() }).nullable(),
      /** Every phone it may name, in the order they are tried (PANT-3738). */
      forward_targets: z.array(z.strictObject({ id: z.string(), label: z.string() })),
      last_seq: z.number().int().nonnegative(),
      /** True when the caller's scopes do not include `read_sensitive`; the caller label is then null. */
      sensitive_withheld: z.boolean(),
      caller_label: untrusted(z.string(), { source: 'party' }).nullable(),
    }),
  ),
});

/** Lists one receptionist's live sessions. The caller label needs `read_sensitive`. */
export const callsLiveListOperation: Operation<typeof liveInput, typeof liveOutput> = {
  name: 'calls.live.list',
  description: "List a receptionist's live calls: channel, runtime, takeover mode, recording state and controls.",
  input: liveInput,
  output: liveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    if (ctx.services.liveCalls === undefined && ctx.services.inService !== undefined) return listInService(ctx, slug);
    const live = await liveCallsOf(ctx, slug);
    const sensitive = maySeeSensitive(ctx);
    const rows = live?.list() ?? [];
    const takeover = rows.length === 0 ? undefined : await ctx.services.takeover?.(ctx.home, slug);
    const targets = await Promise.all(rows.map((s) => takeover?.forwardTargets(s.sessionId) ?? []));
    return {
      sessions: rows.map((s, index) => ({
        session_id: s.sessionId,
        started_at: s.startedAt,
        channel: { id: s.channel.id, kind: s.channel.kind },
        runtime_id: s.runtimeId,
        takeover_mode: s.takeover,
        recording_state: s.recording,
        recording_mode: s.recordingMode,
        controls: [...s.controls],
        forward_target: targets[index]?.[0] ?? null,
        forward_targets: [...(targets[index] ?? [])],
        last_seq: s.lastSeq,
        sensitive_withheld: !sensitive,
        caller_label: sensitive ? (s.caller?.text ?? null) : null,
      })),
    };
  },
};

/**
 * The live calls of the running service, for a process that holds none (the CLI, stdio MCP; PANT-2787),
 * so it can name the session a control acts on. The caller label is withheld: the service sends it
 * apart as marked data, and this list has no place for it. With no service running there are none.
 */
async function listInService(ctx: OperationContext, slug: string): Promise<z.output<typeof liveOutput>> {
  let answer: Awaited<ReturnType<NonNullable<OperationContext['services']['inService']>>>;
  try {
    answer = await ctx.services.inService?.(ctx.home, 'calls.live.list', { slug });
  } catch {
    throw new OperationError('The running Cardea service did not answer in time; run cardea status to see it.');
  }
  if (answer === undefined) return { sessions: [] };
  if (!answer.ok) throw new RefusedOperationError(answer.reason);
  const rows = Array.isArray(answer.data.sessions) ? (answer.data.sessions as Record<string, unknown>[]) : [];
  return liveOutput.parse({
    sessions: rows.map((row) => ({ ...row, sensitive_withheld: true, caller_label: null })),
  });
}

const quotedItem = (source: UntrustedSource) =>
  z.strictObject({
    field: z.string(),
    text: untrusted(z.string(), { source }),
    truncated: z.boolean(),
  });

/** An event's text, grouped by where it came from, so each marked path has one source. */
const eventText = z.strictObject(
  Object.fromEntries(
    EVENT_UNTRUSTED_SOURCES.map((source) => [source, z.array(quotedItem(source)).optional()]),
  ) as Record<UntrustedSource, z.ZodOptional<z.ZodArray<ReturnType<typeof quotedItem>>>>,
);

/** A CLI option arrives as text; a whole number written in digits is read as that number. */
const digits = (value: unknown) => (typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : value);

const eventsInput = z.strictObject({
  slug: slugField,
  /** A live session's id; a finished call keeps it as its call id. */
  session_id: recordIdField.optional(),
  call_id: recordIdField.optional(),
  after_seq: z.preprocess(digits, z.number().int().nonnegative()).default(0),
  limit: z.preprocess(digits, z.number().int().min(1).max(500)).default(50),
  wait_ms: z.preprocess(digits, z.number().int().min(0).max(EVENTS_WAIT_MAX_MS)).default(0),
});

const eventsOutput = z.strictObject({
  session_id: z.string(),
  /** `live`: from the live journal; `store`: from the finished call's record. */
  source: z.enum(['live', 'store']),
  ended: z.boolean(),
  /** The `after_seq` for the next read. */
  last_seq: z.number().int().nonnegative(),
  /** Events evicted from the live journal before this read saw them. */
  gap: z
    .strictObject({
      after_seq: z.number().int().nonnegative(),
      through_seq: z.number().int().nonnegative(),
      evicted: z.number().int().nonnegative(),
    })
    .nullable(),
  events: z.array(
    z.strictObject({
      seq: z.number().int().positive(),
      at: z.string(),
      type: z.string(),
      /** Ids, enums, numbers and booleans only. */
      data: z.record(z.string(), z.unknown()),
      /** False for an event the call record will not keep (text after a recording stop). */
      stored: z.boolean(),
      untrusted: eventText,
    }),
  ),
});

type EventsOutput = z.infer<typeof eventsOutput>;

function toOutputEvent(event: CallEvent & { stored: boolean }): EventsOutput['events'][number] {
  const text: Partial<Record<UntrustedSource, { field: string; text: string; truncated: boolean }[]>> = {};
  for (const [field, value] of Object.entries(event.untrusted ?? {})) {
    if (value === undefined) continue;
    const quoted = text[value.source] ?? [];
    quoted.push({ field, text: value.text, truncated: value.truncated });
    text[value.source] = quoted;
  }
  return {
    seq: event.seq,
    at: event.at,
    type: event.type,
    data: { ...event.data },
    stored: event.stored,
    untrusted: text,
  };
}

function liveResult(
  id: string,
  read: NonNullable<ReturnType<LiveCallsAccess['read']>>,
  afterSeq: number,
  limit: number,
) {
  const events = markStored(read.events, read.stoppedBefore).slice(0, limit);
  return {
    session_id: id,
    source: 'live' as const,
    ended: read.ended,
    last_seq: events.at(-1)?.seq ?? afterSeq,
    gap: read.gap
      ? { after_seq: read.gap.afterSeq, through_seq: read.gap.throughSeq, evicted: read.gap.evicted }
      : null,
    events: events.map(toOutputEvent),
  };
}

/** Reads one call's events after `after_seq`; with `wait_ms`, waits for a newer live event first. */
export const callsEventsOperation: Operation<typeof eventsInput, typeof eventsOutput> = {
  name: 'calls.events',
  description:
    "Read a call's conversation events after a sequence number, from the live call or its record; can wait for new ones.",
  input: eventsInput,
  output: eventsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.events needs the read_sensitive scope.');
    const { slug, after_seq: afterSeq, limit, wait_ms: waitMs } = input;
    if ((input.session_id === undefined) === (input.call_id === undefined)) {
      throw new OperationError('Pass exactly one of session_id or call_id; see cardea calls live or calls list.');
    }
    const id = (input.session_id ?? input.call_id) as string;

    const live = await liveCallsOf(ctx, slug);
    let read = live?.read(id, afterSeq);
    if (live && read && read.events.length === 0 && !read.ended && waitMs > 0) {
      await live.wait(id, afterSeq, waitMs);
      read = live.read(id, afterSeq) ?? read;
    }
    if (read) return liveResult(id, read, afterSeq, limit);

    const records = await ctx.services.callRecords(ctx.home, slug);
    const stored = await records.listEvents(id, afterSeq, limit);
    if (stored === undefined) {
      throw new OperationError(
        `There is no such call or live session for receptionist ${slug}; run cardea calls live ${slug} or cardea calls list ${slug}.`,
      );
    }
    return {
      session_id: id,
      source: 'store',
      ended: true,
      last_seq: stored.at(-1)?.seq ?? afterSeq,
      gap: null,
      events: stored.map((event) => toOutputEvent({ ...event, stored: true })),
    };
  },
};

/** How `cardea calls events --follow` repeats the read: after the last event, waiting for new ones. */
export const callsEventsFollow = {
  next(input: Record<string, unknown>, output: unknown): Record<string, unknown> | undefined {
    const out = output as EventsOutput;
    // A finished call with nothing left to page through is done.
    if (out.ended && out.events.length === 0) return undefined;
    return { ...input, after_seq: out.last_seq, wait_ms: EVENTS_WAIT_MAX_MS };
  },
};
