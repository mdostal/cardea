// Messages whose end nobody knows (s46-gate, D181): the service was asked to send and never answered. They count as
// sent, so nothing goes out twice, until the operator looks and says whether it left.
import { z } from 'zod';
import { PURPOSES } from '../../outgoing/record.js';
import type { OutgoingSend } from '../../outgoing/sends.js';
import { settleSend, unknownSends } from '../../outgoing/settle.js';
import { openReceptionistFile, type ReceptionistStore } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

const row = z.strictObject({
  id: z.string(),
  channel_id: z.string(),
  purpose: z.enum(PURPOSES),
  /** The held reply it was, or the send itself. */
  message: z.string(),
  at: z.string(),
});
const toRow = (send: OutgoingSend) => ({
  id: send.sendId,
  channel_id: send.channelId,
  purpose: send.purpose,
  message: send.messageRef,
  at: send.at,
});

const noSuchSend = (slug: string, id: string) =>
  `There is no message ${id} whose end is unknown. See cardea outgoing list ${slug}.`;

async function withFile<T>(
  ctx: Pick<OperationContext, 'home'>,
  slug: Slug,
  fn: (store: ReceptionistStore) => Promise<T>,
) {
  const file = await openReceptionistFile(ctx.home, slug);
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({ sends: z.array(row) });

export const outgoingListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'outgoing.list',
  description:
    'List the messages and calls of a receptionist whose end nobody knows: the service was asked to send and never answered. Each counts as sent until you say what became of it. Holds no names and no words.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  handler: (ctx, { slug }) => withFile(ctx, slug, async (store) => ({ sends: (await unknownSends(store)).map(toRow) })),
};

const settleInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  left: z.enum(['yes', 'no']).describe('yes: it went out; no: it did not, and a held reply waits for you again'),
});
const settleOutput = z.strictObject({ send: row, left: z.enum(['yes', 'no']) });

export const outgoingSettleOperation: Operation<typeof settleInput, typeof settleOutput> = {
  name: 'outgoing.settle',
  description:
    'Say what became of a message or call whose end nobody knows, after you looked in the service itself. It sends nothing: with no, a held reply waits for your approval again; over the API that answer waits for a person to approve it.',
  input: settleInput,
  output: settleOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  // "It did not" clears the way for a second message, so a client with a token only asks (D41). The person at the
  // terminal or signed in at the browser has looked and says it at once (`browserDecides`).
  approvalRequiredWhen: ({ left }) => left === 'no',
  approvalRequiredWhenLabel: 'left=no: it did not go out, so it may be sent again',
  approvalSummary: ({ slug, id, left }) =>
    `Say that message ${id} of ${slug} ${left === 'no' ? 'did not go out, so it may be sent again' : 'went out'}`,
  precheck: ({ home }, { slug, id }) =>
    withFile({ home }, slug, async (store) =>
      (await unknownSends(store)).some((send) => send.sendId === id) ? undefined : noSuchSend(slug, id),
    ),
  handler: (ctx, { slug, id, left }) =>
    withFile(ctx, slug, async (store) => {
      const send = await settleSend(store, id, left === 'yes');
      if (send === undefined) throw new RefusedOperationError(noSuchSend(slug, id));
      return { send: toRow(send), left };
    }),
};

export const OUTGOING_OPERATIONS = [outgoingListOperation, outgoingSettleOperation] as const;
