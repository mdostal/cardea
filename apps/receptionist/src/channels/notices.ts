// Notices to the operator's own channels (channels plan 4.3). A dispatcher subscribed to the
// conversation outcomes of the process sends one notice per taken message, or per conversation that
// needs attention, on any channel, to every running `operator_only` channel whose adapter has
// `notify`. A notice holds the outcome kind, the time, the channel and a link to the operator UI;
// the caller's text only when the receptionist's `notices.include_summary` is on (a protected key,
// default off), as plain text capped at 500 characters. One notice per outcome, never per turn.
//
// A notice is sent after the outcome is stored and never awaited by the conversation: a `notify` that
// throws is logged without any text and changes nothing. Text written back to a notice is never a
// command; nothing here reads it.
import type { StoredBooking } from '../booking/store.js';
import { missedKindOf } from '../calls/missed.js';
import type { ConversationEvent, ConversationEventBus } from '../events/index.js';

/** The longest summary a notice carries, in characters (code points). */
export const NOTICE_SUMMARY_MAX = 500;

/** Why a conversation that ended without a message still needs the operator. */
const ATTENTION = new Set(['forward_failed', 'operator_unavailable', 'limit_reached']);

/** The running channels of one receptionist, as far as a notice needs them. */
export interface NoticeChannels {
  running(
    audience: 'operator_only',
  ): readonly { id: string; instance: { notify?(notice: { text: string }): Promise<void> } }[];
}

export interface NoticeDeps {
  daily?: {
    slugs(): string[];
    claim(slug: string): Promise<string | undefined>;
  };
  bus: Pick<ConversationEventBus, 'subscribeAll'>;
  /** The running connected channels of a receptionist. */
  channelsOf(slug: string): NoticeChannels | undefined;
  /** Whether the receptionist's `notices.include_summary` is on as stored now. */
  includeSummary(slug: string): Promise<boolean>;
  /** The stored summary of a taken message; read only when the summary is on. */
  summary?(slug: string, messageId: string): Promise<string | undefined>;
  /** The stored summary of a call; read only for a put-through nobody took, when the summary is on (PANT-4292). */
  callSummary?(slug: string, callId: string): Promise<string | undefined>;
  /** The operator UI's address, for the link. */
  operatorUrl?(): string | undefined;
  /** Receives failures; never given anything a party wrote. */
  warn(fields: { receptionist: string; channel: string; error?: unknown }, message: string): void;
}

export interface NoticeDispatcher {
  bookingRequested(slug: string, request: StoredBooking): void;
  /** Sends one fixed line about this receptionist to the same channels; never rejects. */
  tell(slug: string, text: string): Promise<void>;
  /** Resolves once every notice begun so far has been sent or has failed (tests, drain). */
  settled(): Promise<void>;
  close(): void;
}

export type NoticeKind = 'message_taken' | 'not_taken' | 'needs_attention';

/** Whether they were put through and nobody took it, with or without a message left afterwards. */
const nobodyTookIt = (event: Extract<ConversationEvent, { type: 'session.ended' }>): boolean =>
  event.data.why === 'forward_failed' || missedKindOf(event) === 'forward_failed';

/** What a notice is about, from one `session.ended` event; undefined when it needs no notice. */
export function noticeKind(event: ConversationEvent): NoticeKind | undefined {
  if (event.type !== 'session.ended') return undefined;
  if (missedKindOf(event) === 'forward_failed') return 'not_taken';
  if (event.data.outcome === 'message_taken') return 'message_taken';
  const why = event.data.why;
  if (why !== undefined && (ATTENTION.has(why) || why.startsWith('limit_') || why.startsWith('guard_')))
    return 'needs_attention';
  return undefined;
}

/** A summary as a notice carries it: one plain line, no control characters, capped. */
export function plainSummary(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
  const flat = text.replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length <= NOTICE_SUMMARY_MAX ? flat : `${chars.slice(0, NOTICE_SUMMARY_MAX - 1).join('')}…`;
}

export function noticeText(
  kind: NoticeKind,
  event: ConversationEvent,
  link: string | undefined,
  summary: string | undefined,
): string {
  const after = event.type === 'session.ended' && nobodyTookIt(event);
  const what = {
    message_taken: after ? 'Nobody took a call that was put through, and a message was taken' : 'A message was taken',
    not_taken: 'Nobody took a call that was put through, and no message was left',
    needs_attention: 'A conversation needs your attention',
  }[kind];
  const lines = [`${what} on ${event.channel.id} at ${event.at}.`];
  if (link !== undefined) lines.push(link);
  if (summary !== undefined && summary !== '') lines.push(`Summary: ${plainSummary(summary)}`);
  return lines.join('\n');
}

/**
 * Reads what a call stored, waiting a moment for it: the end of a conversation is told just before its record is
 * written. Undefined when it is still not there.
 */
export async function onceStored<T>(
  read: () => Promise<T | undefined>,
  { tries = 20, everyMs = 250 }: { tries?: number; everyMs?: number } = {},
): Promise<T | undefined> {
  for (let left = tries; ; left -= 1) {
    const found = await read();
    if (found !== undefined || left <= 1) return found;
    await new Promise((resolve) => setTimeout(resolve, everyMs).unref?.());
  }
}

export function createNoticeDispatcher(deps: NoticeDeps): NoticeDispatcher {
  const pending = new Set<Promise<void>>();

  const targetsOf = (slug: string) =>
    (deps.channelsOf(slug)?.running('operator_only') ?? []).filter(
      ({ instance }) => typeof instance.notify === 'function',
    );

  const deliver = async (slug: string, targets: ReturnType<typeof targetsOf>, text: string): Promise<void> => {
    await Promise.all(
      targets.map(async ({ id, instance }) => {
        try {
          await instance.notify?.({ text });
        } catch (error) {
          // The adapter's error, never the notice: the notice may hold the summary.
          deps.warn(
            { receptionist: slug, channel: id, error: error instanceof Error ? error.name : 'error' },
            'notice not sent',
          );
        }
      }),
    );
  };

  const follow = (job: Promise<void>): Promise<void> => {
    const settledJob = job.catch(() => undefined);
    pending.add(settledJob);
    return settledJob.finally(() => void pending.delete(settledJob));
  };

  const send = async (event: ConversationEvent, kind: NoticeKind): Promise<void> => {
    const slug = event.scopeId;
    const targets = targetsOf(slug);
    if (targets.length === 0) return;
    let summary: string | undefined;
    const messageId = event.type === 'session.ended' ? event.data.messageId : undefined;
    try {
      if (messageId !== undefined && deps.summary !== undefined && (await deps.includeSummary(slug))) {
        summary = await deps.summary(slug, messageId);
      } else if (kind === 'not_taken' && deps.callSummary !== undefined && (await deps.includeSummary(slug))) {
        summary = await deps.callSummary(slug, event.sessionId);
      }
    } catch (error) {
      deps.warn({ receptionist: slug, channel: event.channel.id, error }, 'notice summary could not be read');
    }
    const base = deps.operatorUrl?.();
    // The operator UI's own pages: the messages list, or the call when it was stored.
    const callId =
      event.type === 'session.ended'
        ? (event.data.callId ?? (kind === 'not_taken' ? event.sessionId : undefined))
        : undefined;
    const link =
      base === undefined
        ? undefined
        : `${base.replace(/\/$/, '')}/ui/${
            kind === 'message_taken' || callId === undefined ? 'messages' : `calls/${encodeURIComponent(callId)}`
          }`;
    await deliver(slug, targets, noticeText(kind, event, link, summary));
  };

  const sendBooking = async (slug: string, request: StoredBooking): Promise<void> => {
    const targets = targetsOf(slug);
    if (!targets.length) return;
    const lines = [`Booking requested at ${request.createdAt}.`, `Slot: ${request.slotStart}`];
    const base = deps.operatorUrl?.();
    if (base)
      lines.push(
        `${base.replace(/\/$/, '')}/ui/meetings#${encodeURIComponent(slug)}/${encodeURIComponent(request.id)}`,
      );
    try {
      if (await deps.includeSummary(slug)) {
        const caller = [request.attendeeName, request.attendeeEmail].filter(Boolean).join(' ');
        lines.push(`Caller: ${plainSummary(caller)}`);
      }
    } catch {
      deps.warn({ receptionist: slug, channel: 'booking' }, 'notice preferences could not be read');
    }
    await deliver(slug, targets, lines.join('\n'));
  };

  // Only fixed labels cross the notice boundary, even with summaries enabled.
  function alert(event: ConversationEvent) {
    switch (event.type) {
      case 'policy.refused':
        return 'Policy refused an outbound reply.';
      case 'triage.routed':
        return event.data.route === 'escalate_or_book' ? 'Inbound escalation.' : undefined;
      case 'triage.quarantined':
        return event.data.knownContact ? 'Known contact quarantined.' : undefined;
      case 'inbound.handoff_mismatch':
        return 'Handoff mismatch.';
    }
  }

  const daily = deps.daily;
  const reported = new Map<string, string>();
  const tick = async () => {
    if (!daily) return;
    const today = new Date().toISOString().slice(0, 10);
    for (const slug of daily.slugs()) {
      if (reported.get(slug) === today || !targetsOf(slug).length) continue;
      try {
        const text = await daily.claim(slug);
        if (text) await deliver(slug, targetsOf(slug), text);
        reported.set(slug, today);
      } catch {
        deps.warn({ receptionist: slug, channel: 'inbound' }, 'Daily report unavailable');
      }
    }
  };
  const timer = daily ? setInterval(() => void follow(tick()), 60000) : undefined;
  timer?.unref();

  const unsubscribe = deps.bus.subscribeAll((event) => {
    const line = alert(event);
    if (line)
      void follow(
        deliver(
          event.scopeId,
          targetsOf(event.scopeId),
          [line, `${deps.operatorUrl?.()?.replace(/\/$/, '') ?? ''}/ui/inbox`].join('\n'),
        ),
      );
    const kind = noticeKind(event);
    if (kind === undefined) return;
    void follow(send(event, kind));
  });

  return {
    bookingRequested(slug, request) {
      void follow(sendBooking(slug, request));
    },
    tell: (slug, text) => follow(deliver(slug, targetsOf(slug), text)),
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    close() {
      clearInterval(timer);
      unsubscribe();
    },
  };
}
