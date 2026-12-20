// The pre-call cheatsheet operation (PANT-2946, S13.8, D27): one screen for the operator before a call that
// `escalate_or_book` leads to. It shows who wrote, their company and role, what they want, what Cardea already
// knows of them (the stored contact's level, their earlier threads), the red flags triage found, and the two
// or three discrete slots the calendar policy allows, or the fallbacks. When the thread is one a dispatch
// started (S13.10, PANT-2939), the sheet also shows that dispatch's context packet: its reason, the context the
// pipeline handed over and the note on this person. It is read on the operator side only:
// nothing here is drafted or sent. Sender, name, subject, preview, the company taken from the sender's
// domain, the dispatch's reason, context values and note, and the rendered sheet came from outside; the output marks them untrusted, so the API and MCP
// return them in the `untrusted` envelope. Reading it changes nothing.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { type DispatchRow, getDispatch, type ItemRow, itemByThread } from '../../dispatch/store.js';
import { storedContactLevels } from '../../policy/identity.js';
import { type Proposal, proposeSlots } from '../../policy/slots.js';
import { readCalendarPolicy } from '../../policy/store.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import {
  buildCheatsheet,
  CHEATSHEET_EARLIER_MAX,
  type DispatchContext,
  renderCheatsheet,
} from '../../triage/cheatsheet.js';
import { earlierThreadsFrom, getInboxThread } from '../../triage/inbound.js';
import { ROLE_TIERS } from '../../triage/signals.js';
import { TRIAGE_ROUTES, TRIAGE_SIGNALS } from '../../triage/types.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { callerText } from './records.js';
import { connectionField, threadField } from './threads.js';

/** How long the calendar may take before the sheet shows its slots as unread. */
const BUSY_READ_MS = 10_000;
const DAYS_AHEAD = 14;

const input = z.strictObject({ slug: slugField, thread: threadField, connection: connectionField.optional() });

const segment = z.strictObject({ start: z.string(), end: z.string(), label: z.string() });

const output = z.strictObject({
  connection: z.string(),
  thread: untrusted(z.string(), { source: 'party' }),
  route: z.enum(TRIAGE_ROUTES),
  verified: z.boolean(),
  known_contact: z.boolean(),
  sender: callerText(),
  sender_name: callerText(),
  /** The registrable domain of the sender's address; null for a free-mail domain. */
  company: callerText(),
  role: z.enum(ROLE_TIERS),
  subject: callerText(),
  preview: callerText(),
  history: z.strictObject({
    level: z.string().nullable(),
    earlier: z.array(z.strictObject({ received_at: z.string(), route: z.enum(TRIAGE_ROUTES), subject: callerText() })),
  }),
  /** The context packet of the dispatch that started this thread; null when no dispatch did. */
  dispatch: z
    .strictObject({
      id: z.string(),
      source: z.string(),
      reason: untrusted(z.string(), { source: 'party' }),
      context: z.array(z.strictObject({ key: z.string(), value: untrusted(z.string(), { source: 'party' }) })),
      note: untrusted(z.string(), { source: 'party' }).nullable(),
    })
    .nullable(),
  /** Operator-only. Never drafted or sent. */
  red_flags: z.array(z.strictObject({ signal: z.enum(TRIAGE_SIGNALS).nullable(), note: z.string() })),
  slots: z.array(segment),
  fallbacks: z.array(
    z.strictObject({
      kind: z.enum(['evening_window', 'async_video', 'screener_call']),
      earliest: z.string().nullable(),
      label: z.string().nullable(),
      segments: z.array(segment),
    }),
  ),
  /** `none`: no calendar policy imported. `unread`: a calendar could not be read, so no ordinary slot is offered. */
  calendar: z.enum(['read', 'unread', 'none']),
  /** The sheet as one screen of plain text. It quotes the sender's words, so it is untrusted as a whole. */
  sheet: untrusted(z.string(), { source: 'party' }),
});

/** The dispatch that started a thread, with its item, as the sheet's packet: reason, context, the person's note. */
function packetOf(d: DispatchRow, item: ItemRow): DispatchContext {
  return {
    source: `dispatch.${d.source}`,
    lines: [
      `Reason: ${d.reason}`,
      ...d.context.map(({ key, value }) => `${key}: ${value}`),
      ...(item.note === null ? [] : [`Note: ${item.note}`]),
    ],
  };
}

/** The slots the stored policy allows now, with the busy times of the calendar when one is set up. */
async function proposalFor(ctx: OperationContext, slug: Slug) {
  let stored: ReturnType<typeof readCalendarPolicy>;
  try {
    stored = readCalendarPolicy(ctx.home, slug);
  } catch {
    return undefined;
  }
  if (stored === undefined) return undefined;
  const { policy } = stored;
  const now = Date.now();
  const window = {
    from: new Date(now).toISOString(),
    to: new Date(now + (DAYS_AHEAD + 1) * 86_400_000).toISOString(),
  };
  let busy: { intervals: readonly { start: string; end: string }[]; complete: boolean } = {
    intervals: [],
    complete: true,
  };
  const read = ctx.services.calendarBusy;
  if (read !== undefined) {
    try {
      busy = (await read(ctx.home, slug, policy.busy_calendars, window, AbortSignal.timeout(BUSY_READ_MS))) ?? busy;
    } catch {
      // A calendar that could not be opened: its busy times are unknown, so nothing ordinary is offered.
      busy = { intervals: [], complete: false };
    }
  }
  return proposeSlots({
    policy,
    busy: busy.intervals,
    busyComplete: busy.complete,
    now,
    daysAhead: DAYS_AHEAD,
  }) satisfies Proposal;
}

export const inboundCheatsheetOperation: Operation<typeof input, typeof output> = {
  name: 'inbound.cheatsheet',
  description:
    'The pre-call cheatsheet of one inbound thread (the connection defaults to channel.gmail): who wrote, company, role, what they want, history, the dispatch context packet when a dispatch started the thread, red flags, and the 2-3 slots the calendar policy allows or its fallbacks. Operator-only; nothing is sent.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, connection = 'channel.gmail', thread }) {
    const file = await openReceptionistFile(ctx.home, slug);
    let found: NonNullable<Awaited<ReturnType<typeof getInboxThread>>>;
    let earlier: Awaited<ReturnType<typeof earlierThreadsFrom>>;
    let level: string | undefined;
    let dispatched: { dispatch: DispatchRow; item: ItemRow } | undefined;
    try {
      const t = await getInboxThread(file.store, connection, thread);
      if (t === undefined)
        throw new OperationError(
          `Receptionist ${slug} has not triaged thread ${thread} on ${connection}; run cardea inbound list ${slug}.`,
        );
      found = t;
      earlier = await earlierThreadsFrom(
        file.store,
        t.senderAddress,
        { channelId: connection, threadId: thread },
        CHEATSHEET_EARLIER_MAX,
      );
      level = await storedContactLevels(file.store).levelOfEmail(t.senderAddress);
      const item = await itemByThread(file.store, connection, thread);
      const dispatch = item === undefined ? undefined : await getDispatch(file.store, item.dispatchId);
      if (item !== undefined && dispatch !== undefined) dispatched = { dispatch, item };
    } finally {
      await file.close();
    }
    const proposal = await proposalFor(ctx, slug);
    const sheet = buildCheatsheet({
      thread: found,
      history: { ...(level === undefined ? {} : { level }), earlier },
      ...(dispatched === undefined ? {} : { dispatch: packetOf(dispatched.dispatch, dispatched.item) }),
      ...(proposal === undefined ? {} : { proposal }),
    });
    return {
      connection,
      thread,
      route: sheet.route,
      verified: sheet.who.verified,
      known_contact: sheet.who.knownContact,
      sender: sheet.who.address,
      sender_name: sheet.who.name,
      company: sheet.company,
      role: sheet.role,
      subject: sheet.want.subject,
      preview: sheet.want.preview,
      history: {
        level: sheet.history.level,
        earlier: sheet.history.earlier.map((e) => ({ received_at: e.receivedAt, route: e.route, subject: e.subject })),
      },
      dispatch:
        dispatched === undefined
          ? null
          : {
              id: dispatched.dispatch.id,
              source: dispatched.dispatch.source,
              reason: dispatched.dispatch.reason,
              context: dispatched.dispatch.context.map(({ key, value }) => ({ key, value })),
              note: dispatched.item.note,
            },
      red_flags: sheet.redFlags.map(({ signal, note }) => ({ signal, note })),
      slots: sheet.slots.map(({ start, end, label }) => ({ start, end, label })),
      fallbacks: sheet.fallbacks.map((f) => ({
        kind: f.kind,
        earliest: f.kind === 'screener_call' ? f.earliest : null,
        label: f.kind === 'screener_call' ? f.label : null,
        segments: f.kind === 'evening_window' ? f.segments.map(({ start, end, label }) => ({ start, end, label })) : [],
      })),
      calendar: sheet.calendar,
      sheet: renderCheatsheet(sheet),
    };
  },
};

export const CHEATSHEET_OPERATIONS = [inboundCheatsheetOperation] as const;
