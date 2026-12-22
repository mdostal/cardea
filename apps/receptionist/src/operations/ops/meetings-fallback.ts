// Notetaker fallback (PANT-2763, D97): when the notetaker is out of a meeting, the operator is offered
// local capture of it, once, on their own channels.
//
// - `meetings.fallback.report` is the operator's one tap: the notetaker was removed (an objection, so no
//   room audio of that meeting is ever captured) or was never invited. It opens no audio.
// - `meetings.fallback.dismiss` says no to the offer. Starting a capture (meetings.capture.start) is the
//   other answer.
// - `meetings.fallback.status` shows the signal, whether it was an objection, the answer and the offer.
//
// The offer line names the receptionist and the meeting id only: no title, name or link.
import { z } from 'zod';
import type { FallbackOffer, MeetingFallbackServices } from '../../core/meetings-fallback.js';
import { FALLBACK_ANSWERS, FALLBACK_REPORTS, FALLBACK_SIGNALS } from '../../meetings/fallback/types.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

const fallbackOf = (ctx: OperationContext): MeetingFallbackServices => {
  if (ctx.services.meetingFallback === undefined) {
    throw new RefusedOperationError('The notetaker fallback is not available in this build.');
  }
  return ctx.services.meetingFallback;
};

const offerOutput = z.strictObject({
  id: z.string(),
  /** The first signal that the notetaker is out of this meeting; null when there was none. */
  signal: z.enum(FALLBACK_SIGNALS).nullable(),
  /** A removal or a refusal at the door: room audio of this meeting is never captured. */
  objection: z.boolean(),
  offered_at: z.string().nullable(),
  answer: z.enum(FALLBACK_ANSWERS).nullable(),
  answered_at: z.string().nullable(),
  /** The line the operator is sent, while the offer stands unanswered. */
  offer: z.string().nullable(),
  /** True when this call made the offer: it sent the line to the operator's channels. */
  offered: z.boolean(),
});

const shown = (result: FallbackOffer): z.infer<typeof offerOutput> => ({
  id: result.id,
  signal: result.fallback?.signal ?? null,
  objection: result.fallback?.objection ?? false,
  offered_at: result.fallback?.offeredAt ?? null,
  answer: result.fallback?.answer ?? null,
  answered_at: result.fallback?.answeredAt ?? null,
  offer: result.offer,
  offered: result.offered,
});

const reportInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  what: z.enum(FALLBACK_REPORTS).default('removed'),
});

/** The operator's one tap: the notetaker is out of this meeting. */
export const meetingsFallbackReportOperation: Operation<typeof reportInput, typeof offerOutput> = {
  name: 'meetings.fallback.report',
  description:
    'Say that the notetaker is out of one meeting: what removed (default), the host removed it, which counts as an objection, so room audio of that meeting is never captured; or not_invited, it was never asked in. The operator is offered local capture once, on their own channels. Nothing is opened: start a capture with meetings.capture.start, or dismiss the offer.',
  input: reportInput,
  output: offerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, what }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const result = await fallbackOf(ctx).report(ctx.home, slug, { id, what }, by);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return shown(result);
  },
};

const idInput = z.strictObject({ slug: slugField, id: recordIdField });

/** No local capture of this meeting. */
export const meetingsFallbackDismissOperation: Operation<typeof idInput, typeof offerOutput> = {
  name: 'meetings.fallback.dismiss',
  description:
    'Say no to the offer of local capture of one meeting. An objection stays: room audio of that meeting is still never captured.',
  input: idInput,
  output: offerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const result = await fallbackOf(ctx).dismiss(ctx.home, slug, { id }, by);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return shown(result);
  },
};

/** Whether the notetaker is out of this meeting, and what the operator did about it. */
export const meetingsFallbackStatusOperation: Operation<typeof idInput, typeof offerOutput> = {
  name: 'meetings.fallback.status',
  description:
    'Whether the notetaker is out of one meeting, by which signal, whether that was an objection, and the offer of local capture and its answer.',
  input: idInput,
  output: offerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const result = await fallbackOf(ctx).status(ctx.home, slug, { id });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return shown(result);
  },
};

export const MEETINGS_FALLBACK_OPERATIONS = [
  meetingsFallbackReportOperation,
  meetingsFallbackDismissOperation,
  meetingsFallbackStatusOperation,
] as const;
