// The operations on the agents that may talk to a receptionist over A2A (c4-a2a-exposure, channels plan
// 4.6, 4.9), on the CLI, the operator API and MCP.
//
// - `a2a.peers.add` and `a2a.peers.rotate` are approval-required: over the API and MCP they only create
//   a pending approval. Both leave the peer without a token.
// - `a2a.peers.remove` is confirmed.
// - `a2a.peers.list` reads. A label is text somebody typed and comes back only under `untrusted`.
// - No operation returns a token. It is made and shown once by `cardea a2a peers token`, a command at a
//   terminal that wraps no operation (operations/exclusions.ts).
import { z } from 'zod';
import { AGENT_PEER_ID } from '../../contracts/agent-peers.js';
import { untrusted } from '../../control/untrusted.js';
import { AGENT_LABEL_MAX } from '../../knowledge/agent-peers.js';
import { OperationError } from '../registry.js';
import type {
  AgentPeerChange,
  AgentPeerRow,
  AgentPeerServices,
  ChangeBy,
  Operation,
  OperationContext,
} from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

const peersOf = (ctx: OperationContext): AgentPeerServices => {
  if (ctx.services.agentPeers === undefined) throw new OperationError('agent peers are not available here.');
  return ctx.services.agentPeers;
};

const peerField = z.string().regex(AGENT_PEER_ID, 'a peer is named by its id in cardea a2a peers list');

const labelField = z
  .string()
  .trim()
  .min(1, 'a label is empty; say whose agent this is')
  .max(AGENT_LABEL_MAX)
  .refine((label) => !/\p{Cc}/u.test(label), 'a label is one line of plain text');

const peerOutput = z.strictObject({
  id: z.string(),
  state: z.enum(['active', 'waiting', 'removed']),
  created_at: z.string(),
  rotated_at: z.string().nullable(),
  removed_at: z.string().nullable(),
});

const withoutLabel = ({ label: _label, ...row }: AgentPeerRow) => row;

const changeOutput = z.strictObject({
  receptionist: z.string(),
  peer: peerOutput,
  lines: z.array(z.string()),
  next: z.string(),
});

const changed = (slug: string, result: AgentPeerChange, lines: string[], next: (id: string) => string) => {
  if (!result.ok) throw new OperationError(result.reason);
  return { receptionist: slug, peer: withoutLabel(result.peer), lines, next: next(result.peer.id) };
};

const tokenCommand = (slug: string) => (id: string) => `cardea a2a peers token ${slug} ${id}`;

const addInput = z.strictObject({ slug: slugField, label: labelField });

const addText = ({ slug, label }: z.infer<typeof addInput>): string =>
  `Let the agent ${JSON.stringify(label)} talk to ${slug}, once you make its token. It is held to the same rules as a caller.`;

/** Lets one more agent talk to a receptionist, once it has a token. */
export const a2aPeersAddOperation: Operation<typeof addInput, typeof changeOutput> = {
  name: 'a2a.peers.add',
  description:
    'Add another agent that may talk to a receptionist over A2A. A person has to approve it at a terminal. The result holds the id of the peer and no token: the peer can do nothing until a person makes its token with cardea a2a peers token.',
  input: addInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(addText),
  confirm: {
    required: () => true,
    describe: addText,
    scriptable: false,
  },
  async handler(ctx, { slug, label }) {
    return changed(
      slug,
      await peersOf(ctx).add(ctx.home, { slug, label }, changedBy(ctx)),
      ['It has no token yet, so its requests are refused.'],
      tokenCommand(slug),
    );
  },
};

const peerInput = z.strictObject({ slug: slugField, peer: peerField });

const rotateText = ({ slug, peer }: z.infer<typeof peerInput>): string =>
  `Take away the token the agent ${peer} reaches ${slug} with. Its next request is refused, until you make a new token and give it to the agent.`;

/** Takes a peer's token away, so a new one can be made. */
export const a2aPeersRotateOperation: Operation<typeof peerInput, typeof changeOutput> = {
  name: 'a2a.peers.rotate',
  description:
    'Take the token of an agent away at once, so that a new one can be made for it. A person has to approve it at a terminal. The result holds no token: a person makes the new one with cardea a2a peers token.',
  input: peerInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(rotateText),
  confirm: {
    required: () => true,
    describe: rotateText,
    scriptable: false,
  },
  async handler(ctx, { slug, peer }) {
    return changed(
      slug,
      await peersOf(ctx).rotate(ctx.home, { slug, peer }, changedBy(ctx)),
      ['Its token no longer works.'],
      tokenCommand(slug),
    );
  },
};

/** Removes a peer for good. */
export const a2aPeersRemoveOperation: Operation<typeof peerInput, typeof changeOutput> = {
  name: 'a2a.peers.remove',
  description:
    'Remove an agent: its token stops working on its next request and it can never be given another. The calls it made stay in the records.',
  input: peerInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, peer }) =>
      `Remove ${peer} from ${slug}. Its token stops working, and it can never be given another.`,
    scriptable: true,
  },
  async handler(ctx, { slug, peer }) {
    return changed(
      slug,
      await peersOf(ctx).remove(ctx.home, { slug, peer }, changedBy(ctx)),
      ['Its token no longer works. Its conversations stay in the records.'],
      () => `cardea a2a peers list ${slug}`,
    );
  },
};

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({
  receptionist: z.string(),
  /** Where the public card is: what the other agent's operator is given, with a token. */
  card: z.string().nullable(),
  peers: z.array(peerOutput.extend({ label: untrusted(z.string(), { source: 'operator' }) })),
});

/** Lists the peers of one receptionist. */
export const a2aPeersListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'a2a.peers.list',
  description:
    'List the agents that may talk to a receptionist over A2A: id, whether each has a token (active), waits for one (waiting) or was removed, and the address of the public card. Never a token. A label comes back under untrusted.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const { peers, card } = await peersOf(ctx).list(ctx.home, slug);
    return { receptionist: slug, card, peers };
  },
};

export const A2A_OPERATIONS = [
  a2aPeersAddOperation,
  a2aPeersRotateOperation,
  a2aPeersRemoveOperation,
  a2aPeersListOperation,
] as const;
