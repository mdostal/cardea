// The agents that may talk to one receptionist over A2A (c4-a2a-exposure, channels plan 4.6): their
// rows in the receptionist's own file, so a peer of one receptionist means nothing to another (D10).
//
// - A token is 32 random bytes. It is returned once, to the command that shows it at a terminal, and
//   only its hash is kept; a lookup compares hashes in constant time and looks at every one.
// - A peer has no token until somebody makes one at a terminal, after it was added and after each
//   rotation. A peer that has one gets no second.
// - A removed peer keeps its row and loses its token for good.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/sqlite.js';

/** How many peers one receptionist may have at a time. */
export const MAX_AGENT_PEERS = 50;

/** A label is a short line the operator reads in a list. */
export const AGENT_LABEL_MAX = 80;

export interface AgentPeer {
  readonly id: string;
  readonly label: string;
  /** `waiting` has no token yet: `cardea a2a peers token` makes one. */
  readonly state: 'active' | 'waiting' | 'removed';
  readonly createdAt: string;
  readonly rotatedAt?: string;
  readonly removedAt?: string;
}

interface Row {
  id: string;
  label: string;
  token_hash: string | null;
  created_at: string;
  rotated_at: string | null;
  removed_at: string | null;
}

const toPeer = (row: Row): AgentPeer => ({
  id: row.id,
  label: row.label,
  state: row.removed_at !== null ? 'removed' : row.token_hash === null ? 'waiting' : 'active',
  createdAt: row.created_at,
  ...(row.rotated_at === null ? {} : { rotatedAt: row.rotated_at }),
  ...(row.removed_at === null ? {} : { removedAt: row.removed_at }),
});

const hashOf = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

const find = (db: Store, id: string) => db.get<Row>('select * from a2a_peers where id = ?', [id]);

/** Every peer, oldest first, removed ones included. */
export async function listAgentPeers(db: Store): Promise<AgentPeer[]> {
  return (await db.all<Row>('select * from a2a_peers order by created_at, id')).map(toPeer);
}

/** Adds a peer with no token; undefined when there are as many as there may be. */
export async function addAgentPeer(tx: Store, label: string, at: string): Promise<AgentPeer | undefined> {
  const held = await tx.get<{ n: number }>('select count(*) as n from a2a_peers where removed_at is null');
  if ((held?.n ?? 0) >= MAX_AGENT_PEERS) return undefined;
  const id = `peer_${randomBytes(8).toString('hex')}`;
  await tx.run('insert into a2a_peers (id, label, created_at) values (?, ?, ?)', [id, label, at]);
  return { id, label, state: 'waiting', createdAt: at };
}

/** Makes the token of a peer that has none and returns it, the one time it exists outside the peer. */
export async function makeAgentToken(
  tx: Store,
  id: string,
): Promise<{ ok: true; token: string; peer: AgentPeer } | { ok: false; reason: 'unknown' | 'has_token' }> {
  const row = await find(tx, id);
  if (row === undefined || row.removed_at !== null) return { ok: false, reason: 'unknown' };
  if (row.token_hash !== null) return { ok: false, reason: 'has_token' };
  const token = randomBytes(32).toString('base64url');
  await tx.run('update a2a_peers set token_hash = ? where id = ?', [hashOf(token).toString('hex'), id]);
  return { ok: true, token, peer: { ...toPeer(row), state: 'active' } };
}

/** Takes a peer's token away at once; a new one is made at a terminal. Undefined when there is no such peer. */
export async function rotateAgentPeer(tx: Store, id: string, at: string): Promise<AgentPeer | undefined> {
  const row = await find(tx, id);
  if (row === undefined || row.removed_at !== null) return undefined;
  await tx.run('update a2a_peers set token_hash = null, rotated_at = ? where id = ?', [at, id]);
  return toPeer({ ...row, token_hash: null, rotated_at: at });
}

/** Removes a peer for good. Undefined when there is no such peer, or it was removed before. */
export async function removeAgentPeer(tx: Store, id: string, at: string): Promise<AgentPeer | undefined> {
  const row = await find(tx, id);
  if (row === undefined || row.removed_at !== null) return undefined;
  await tx.run('update a2a_peers set token_hash = null, removed_at = ? where id = ?', [at, id]);
  return toPeer({ ...row, token_hash: null, removed_at: at });
}

/** The peer a token belongs to. Every stored hash is compared, whatever the answer. */
export async function peerOfToken(db: Store, token: string): Promise<string | undefined> {
  const rows = await db.all<{ id: string; token_hash: string }>(
    'select id, token_hash from a2a_peers where token_hash is not null and removed_at is null',
  );
  const given = hashOf(token);
  let found: string | undefined;
  for (const row of rows) {
    const held = Buffer.from(row.token_hash, 'hex');
    if (held.length === given.length && timingSafeEqual(held, given)) found = row.id;
  }
  return found;
}
