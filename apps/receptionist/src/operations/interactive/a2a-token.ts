// `cardea a2a peers token <slug> <peer-id>` (c4-a2a-exposure, channels plan 4.6). It makes the token of
// a peer that has none and prints it, so it is not an operation and has no API or MCP form; it is
// listed in operations/exclusions.ts. Trust rules: it runs only when stdout and stdin are a terminal,
// so the token never lands in a file or a log; the token is printed once and only its hash is stored;
// a peer that has a token gets no second one.
import { AGENT_PEER_ID } from '../../contracts/agent-peers.js';
import { resolveHome } from '../../home/resolve.js';
import { parseSlug } from '../../store/slug.js';
import type { OperationServices } from '../types.js';

export interface A2aTokenIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  services: Pick<OperationServices, 'agentPeers'>;
  write(text: string): void;
}

export async function runA2aToken(opts: { home?: string; slug: string; peer: string }, io: A2aTokenIo): Promise<void> {
  if (!io.isTerminal) {
    throw new Error(
      'Refusing to make a token: standard output is not a terminal, so the token could end up in a file or a log. ' +
        'Run this in an interactive terminal. Nothing changed.',
    );
  }
  const slug = parseSlug(opts.slug);
  if (!slug.ok) throw new Error(slug.reason);
  if (!AGENT_PEER_ID.test(opts.peer)) throw new Error('A peer is named by its id in `cardea a2a peers list`.');
  const { agentPeers } = io.services;
  if (agentPeers === undefined) throw new Error('Agent peers are not available here.');
  const home = resolveHome({ flag: opts.home, env: io.env });
  const made = await agentPeers.makeToken(
    home,
    { slug: slug.slug, peer: opts.peer },
    { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
  );
  if (!made.ok) throw new Error(made.reason);
  const { card } = await agentPeers.list(home, slug.slug);
  io.write(
    `The token of ${opts.peer}, shown once:\n\n    ${made.token}\n\n` +
      'Give it to the person who runs that agent, over a channel you trust. It goes in the header "Authorization: Bearer <token>".\n' +
      (card === null
        ? `There is no address to give them yet. Once channel.a2a is connected and this install has a public address, run cardea a2a peers list ${slug.slug}.\n`
        : `The address of the card, which tells the agent the rest:\n\n    ${card}\n`),
  );
}
