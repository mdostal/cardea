// Who answers a mail thread (PANT-2937, plan G24): `threads.owner.show` reads the owners a
// receptionist keeps per connection and thread; `threads.owner.set` hands a thread to Cardea, to
// another tool, or to the operator. Setting is protected (D41): over the API and MCP it only
// creates a pending approval, and it takes effect once a person approves it at the terminal. The
// running channel publishes the change as `thread.owner_changed` on the session of the thread's
// next message. A thread id is the platform's, returned under `untrusted`.
import { z } from 'zod';
import { ACCOUNT_LABEL } from '../../channels/connection.js';
import { untrusted } from '../../control/untrusted.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import {
  listThreadOwners,
  setThreadOwner,
  THREAD_ID,
  THREAD_OWNER_SOURCES,
  THREAD_OWNERS,
} from '../../threads/owners.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { byName, connectionName } from './plain-words.js';

/** A connection key: a channel adapter id, and `:<account>` for another account of it. */
export const connectionField = z
  .string()
  .max(96)
  .refine((value) => {
    const [id, account, extra] = value.split(':');
    return (
      extra === undefined &&
      /^channel\.[a-z0-9][a-z0-9_-]*$/.test(id ?? '') &&
      (account === undefined || ACCOUNT_LABEL.test(account))
    );
  }, 'a connection is a channel adapter id, then :<account> for another account (channel.gmail:work)')
  .describe('the connection: channel.gmail for the first Gmail account, channel.gmail:<account> for another');
export const threadField = z
  .string()
  .regex(THREAD_ID, 'a thread id is letters, digits, _ and -')
  .describe('the thread id');

const row = z.strictObject({
  connection: z.string(),
  thread: untrusted(z.string(), { source: 'party' }),
  owner: z.enum(THREAD_OWNERS),
  set_by: z.enum(THREAD_OWNER_SOURCES),
  changed_at: z.string(),
});

const showInput = z.strictObject({
  slug: slugField,
  connection: connectionField.optional(),
  thread: threadField.optional(),
});
const showOutput = z.strictObject({ receptionist: z.string(), owners: z.array(row) });

export const threadsOwnerShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'threads.owner.show',
  description:
    'Show who answers mail threads of a receptionist: cardea (it may draft), other_tool or operator (observed, never drafted), newest first. A thread with no row is Cardea’s. Filter by connection and thread.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, connection, thread }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      const rows = await listThreadOwners(file.store, connection);
      return {
        receptionist: slug,
        owners: rows.filter((r) => thread === undefined || r.thread === thread),
      };
    } finally {
      await file.close();
    }
  },
};

const setInput = z.strictObject({
  slug: slugField,
  thread: threadField,
  owner: z.enum(THREAD_OWNERS).describe('cardea, other_tool or operator'),
  connection: connectionField.optional(),
});
const setOutput = z.strictObject({
  receptionist: z.string(),
  connection: z.string(),
  owner: z.enum(THREAD_OWNERS),
  from: z.enum([...THREAD_OWNERS, 'none']),
  changed: z.boolean(),
});

const DEFAULT_CONNECTION = 'channel.gmail';

const ownerText = ({ slug, thread, owner, connection }: z.infer<typeof setInput>): string =>
  `${
    owner === 'cardea'
      ? `Let ${slug} draft replies in one conversation`
      : `Keep ${slug} out of one conversation, which ${owner === 'operator' ? 'you answer yourself' : 'another tool answers'}: it only reads along`
  } (${thread}, on ${connectionName(connection ?? DEFAULT_CONNECTION)}).`;

export const threadsOwnerSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'threads.owner.set',
  description:
    'Set who answers one mail thread: cardea (the receptionist may draft in it), other_tool or operator (only observed). Needs a person to approve it at the terminal; over the API and MCP this creates a pending approval. The connection defaults to channel.gmail.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(ownerText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ownerText,
  },
  async handler(ctx, { slug, thread, owner, connection = DEFAULT_CONNECTION }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      const result = await setThreadOwner(file.store, { connection, thread, owner, by: 'operator' });
      return { receptionist: slug, connection, owner, ...result };
    } finally {
      await file.close();
    }
  },
};

export const THREADS_OPERATIONS = [threadsOwnerShowOperation, threadsOwnerSetOperation] as const;
