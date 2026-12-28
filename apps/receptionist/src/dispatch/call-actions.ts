// Sending a call's action items on (PANT-3400): the operator passes the action items of a call's notes
// to the pipeline behind the dispatch webhook (`dispatch webhook set`), which can make tickets of them.
// It is the same connection outcomes use: one POST, signed the same way (`signWebhook`), to the same
// address. The item texts, the words a person used and who said them came from the call, so they are
// under `untrusted`, as on the operator API. The delivery id is the same for the same items of the same
// call, so a receiver that keys on it makes each ticket once however often the operator sends.
// Nothing is retried: the operator sees a failure at once and sends again.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CallAction } from '../calls/notes.js';
import { ACTION_KINDS } from '../calls/notes.js';
import type { Store } from '../store/sqlite.js';
import { getWebhook } from './store.js';
import { DELIVERY_HEADER, SIGNATURE_HEADER, signWebhook, TIMESTAMP_HEADER, webhookUrl } from './webhook.js';

export const CALL_ACTIONS_KIND = 'call.actions';
const TIMEOUT_MS = 5000;

/** What one delivery of a call's action items carries. */
export const callActionsBody = z.strictObject({
  id: z.string(),
  kind: z.literal(CALL_ACTIONS_KIND),
  at: z.string(),
  receptionist: z.string(),
  call: z.string(),
  actions: z.array(
    z.strictObject({
      index: z.number().int(),
      kind: z.enum(ACTION_KINDS),
      owner: z.string(),
      from: z.enum(['cardea', 'circleback']),
    }),
  ),
  untrusted: z.strictObject({
    actions: z.array(
      z.strictObject({
        index: z.number().int(),
        text: z.string(),
        owner_name: z.string().nullable(),
        words: z.string().nullable(),
        said_by: z.string().nullable(),
      }),
    ),
  }),
});
export type CallActionsBody = z.infer<typeof callActionsBody>;

export type SendCallActionsResult =
  | { ok: true; delivery: string; to: string }
  | { ok: false; reason: 'no_webhook' | 'bad_address' | 'failed'; detail?: string };

export interface SendCallActionsInput {
  slug: string;
  callId: string;
  /** The items to send with their place in the notes, which the receiver sees as `index`. */
  actions: ReadonlyArray<{ index: number; action: CallAction }>;
  fetch: typeof fetch;
  now: Date;
}

/** Posts the action items to the receptionist's dispatch webhook, signed with its secret. */
export async function sendCallActions(store: Store, input: SendCallActionsInput): Promise<SendCallActionsResult> {
  const hook = await getWebhook(store);
  if (hook === undefined) return { ok: false, reason: 'no_webhook' };
  const url = webhookUrl(hook.url);
  if (url === undefined) return { ok: false, reason: 'bad_address' };
  const delivery = `call-actions-${createHash('sha256')
    .update(JSON.stringify([input.slug, input.callId, input.actions.map(({ index, action }) => [index, action.text])]))
    .digest('hex')
    .slice(0, 32)}`;
  const body = JSON.stringify({
    id: delivery,
    kind: CALL_ACTIONS_KIND,
    at: input.now.toISOString(),
    receptionist: input.slug,
    call: input.callId,
    actions: input.actions.map(({ index, action }) => ({
      index,
      kind: action.kind ?? 'agreed',
      owner: action.owner,
      from: action.from ?? 'cardea',
    })),
    untrusted: {
      actions: input.actions.map(({ index, action }) => ({
        index,
        text: action.text,
        owner_name: action.ownerName,
        words: action.words ?? null,
        said_by: action.saidBy ?? null,
      })),
    },
  } satisfies CallActionsBody);
  const timestamp = Math.floor(input.now.getTime() / 1000);
  try {
    const response = await input.fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        'user-agent': 'cardea-webhook/1',
        [TIMESTAMP_HEADER]: String(timestamp),
        [SIGNATURE_HEADER]: signWebhook(hook.secret, timestamp, body),
        [DELIVERY_HEADER]: delivery,
      },
      body,
    });
    if (!response.ok) return { ok: false, reason: 'failed', detail: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, reason: 'failed', detail: error instanceof Error ? error.message.slice(0, 120) : undefined };
  }
  return { ok: true, delivery, to: url.origin };
}
