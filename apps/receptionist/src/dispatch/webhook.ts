// The signed webhook outcomes go to (PANT-2939, D87). Optional: a receptionist with none is read with
// `outcomes.list`. Each outcome is one POST with an HMAC-SHA256 signature over `<timestamp>.<body>`,
// made with the secret Cardea made when the operator set the webhook (shown once, at the terminal).
// The receiver checks it with `verifyWebhook`, which also refuses an old timestamp. Text a person or
// the receptionist wrote (handover notes, the reason a person was skipped) is under `untrusted`, as
// on the operator API. A failed delivery is tried again after a growing pause, eight times at most;
// `outcomes.list` still has it. The network call is a seam: tests pass a fake `fetch`.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../store/sqlite.js';
import { getWebhook, markDelivered, markDeliveryFailed, type OutcomeRow, undeliveredOutcomes } from './store.js';

export const SIGNATURE_HEADER = 'x-cardea-signature';
export const TIMESTAMP_HEADER = 'x-cardea-timestamp';
export const DELIVERY_HEADER = 'x-cardea-delivery';
/** How long a receiver should accept a timestamp for, in seconds. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;
const TIMEOUT_MS = 5000;

/** An address Cardea may post to: https, or plain http only to this machine. */
export function webhookUrl(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return undefined;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url;
  return undefined;
}

/** The signature header value for `body` sent at `timestamp` (seconds). */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** What a receiver does: true when `signature` is the secret's, for a timestamp that is recent. */
export function verifyWebhook(
  secret: string,
  input: { signature: string; timestamp: string; body: string; now?: Date },
): boolean {
  const seconds = Number(input.timestamp);
  if (!Number.isInteger(seconds)) return false;
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - seconds) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signWebhook(secret, seconds, input.body));
  const given = Buffer.from(input.signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** What one webhook delivery carries. */
export const webhookBody = z.strictObject({
  id: z.string(),
  seq: z.number().int(),
  kind: z.string(),
  at: z.string(),
  receptionist: z.string(),
  dispatch: z.string(),
  source: z.string(),
  list_ref: z.string().nullable(),
  person_ref: z.string(),
  channel: z.string(),
  thread: z.strictObject({ connection: z.string(), id: z.string() }).nullable(),
  untrusted: z.strictObject({ notes: z.string().nullable(), detail: z.string().nullable() }),
});
export type WebhookBody = z.infer<typeof webhookBody>;

export interface DeliveryContext {
  slug: string;
  fetch: typeof fetch;
  now(): Date;
  /** The facts of an outcome's dispatch and person, which the outcome row does not hold. */
  describe(
    outcome: OutcomeRow,
  ): Promise<Pick<WebhookBody, 'source' | 'list_ref' | 'person_ref' | 'channel'> & { connection: string }>;
}

export interface DeliveryReport {
  configured: boolean;
  delivered: number;
  failed: number;
}

/** Delivers the outcomes that have not gone out yet, oldest first; stops at the first that fails, to keep order. */
export async function deliverOutcomes(store: Store, ctx: DeliveryContext): Promise<DeliveryReport> {
  const hook = await getWebhook(store);
  if (hook === undefined) return { configured: false, delivered: 0, failed: 0 };
  const url = webhookUrl(hook.url);
  const report: DeliveryReport = { configured: true, delivered: 0, failed: 0 };
  if (url === undefined) return report;
  for (const outcome of await undeliveredOutcomes(store)) {
    // One that failed waits out its pause, and the ones after it wait with it: the receiver sees them in order.
    if (outcome.deliveryNextAt !== null && outcome.deliveryNextAt > ctx.now().toISOString()) break;
    const facts = await ctx.describe(outcome);
    const body = JSON.stringify({
      id: outcome.id,
      seq: outcome.seq,
      kind: outcome.kind,
      at: outcome.at,
      receptionist: ctx.slug,
      dispatch: outcome.dispatchId,
      source: facts.source,
      list_ref: facts.list_ref,
      person_ref: facts.person_ref,
      channel: facts.channel,
      thread: outcome.thread === null ? null : { connection: facts.connection, id: outcome.thread },
      untrusted: { notes: outcome.notes, detail: outcome.detail },
    } satisfies WebhookBody);
    const sent = ctx.now();
    const timestamp = Math.floor(sent.getTime() / 1000);
    try {
      const response = await ctx.fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'cardea-webhook/1',
          [TIMESTAMP_HEADER]: String(timestamp),
          [SIGNATURE_HEADER]: signWebhook(hook.secret, timestamp, body),
          [DELIVERY_HEADER]: outcome.id,
        },
        body,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await markDelivered(store, outcome.id, ctx.now());
      report.delivered += 1;
    } catch (error) {
      const why = error instanceof Error ? error.message.slice(0, 120) : 'delivery failed';
      await markDeliveryFailed(store, outcome, why, ctx.now());
      report.failed += 1;
      break;
    }
  }
  return report;
}
