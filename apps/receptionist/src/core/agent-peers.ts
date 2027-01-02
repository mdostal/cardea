// The agents that may talk to a receptionist over A2A, as the running service and the operator's
// commands use them (c4-a2a-exposure, channels plan 4.6).
//
// - `createAgentPeers` is what the channel is given: whose token is this, and one audit row per request.
//   The file is opened for the moment of one read or one write, so a token that was rotated or a peer
//   that was removed by another process fails on its next request.
// - `createAgentPeerServices` is behind the `a2a.peers` operations and the token command. A token is
//   made by that command alone and returned to it once; no operation returns one, and neither a token
//   nor a label is ever in an audit row.

import type { DoctorFinding } from '@cardea/conversation';
import { A2A_ROUTE_CARD } from '../adapters/channel/a2a/endpoint.js';
import { A2A_CHANNEL_ID } from '../adapters/channel/a2a/settings.js';
import type { AgentPeers } from '../contracts/agent-peers.js';
import type { HomePath } from '../home/resolve.js';
import {
  type AgentPeer,
  addAgentPeer,
  listAgentPeers,
  MAX_AGENT_PEERS,
  makeAgentToken,
  peerOfToken,
  removeAgentPeer,
  rotateAgentPeer,
} from '../knowledge/agent-peers.js';
import { A2A_PEER_ACTION, A2A_REQUEST, type A2aPeerAction, writeAudit } from '../log/audit.js';
import type { AgentPeerRow, AgentPeerServices, ChangeBy } from '../operations/types.js';
import { PUBLIC_BASE_URL_KEY } from '../phone/stored.js';
import { publicRoutePath } from '../public/route-grammar.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile, type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { openSystemStore } from '../store/system-store.js';

const opened = async <T>(home: HomePath, slug: Slug, fn: (store: ReceptionistStore) => Promise<T>): Promise<T> => {
  const { store, close } = await openReceptionistFile(home, slug);
  try {
    return await fn(store);
  } finally {
    await close();
  }
};

/** What `channel.a2a` of one receptionist is told about its peers. */
export function createAgentPeers(home: HomePath, slug: Slug): AgentPeers {
  return {
    identify: (token) => readReceptionistFile(home, slug, (db) => peerOfToken(db, token)),
    record: ({ peerId, method, result }) =>
      opened(home, slug, (store) =>
        writeAudit(store, {
          kind: A2A_REQUEST,
          actor: 'system',
          receptionistId: store.receptionistId,
          ...(peerId === undefined ? {} : { subjectId: peerId }),
          method,
          result,
        }),
      ),
  };
}

const toRow = (peer: AgentPeer): AgentPeerRow => ({
  id: peer.id,
  label: peer.label,
  state: peer.state,
  created_at: peer.createdAt,
  rotated_at: peer.rotatedAt ?? null,
  removed_at: peer.removedAt ?? null,
});

const UNKNOWN_PEER = 'there is no such peer; run cardea a2a peers list. Nothing changed.';

/** Where the card of a receptionist is, when its channel has a route and the install an address. */
async function cardAddress(home: HomePath, slug: Slug): Promise<string | undefined> {
  const system = await openSystemStore(home);
  try {
    const base = (await system.installSettings())[PUBLIC_BASE_URL_KEY];
    const row = await system.getReceptionist(slug);
    if (base === undefined || base === '' || row === undefined) return undefined;
    const binding = (await system.listRouteBindings(row.id)).find(({ adapterId }) => adapterId === A2A_CHANNEL_ID);
    if (binding === undefined) return undefined;
    return `${base.replace(/\/+$/, '')}${publicRoutePath('http', binding.routeId, A2A_ROUTE_CARD)}`;
  } finally {
    await system.close();
  }
}

export function createAgentPeerServices(): AgentPeerServices {
  const audited = (tx: Store, receptionistId: string, action: A2aPeerAction, id: string, by: ChangeBy) =>
    writeAudit(tx, {
      kind: A2A_PEER_ACTION,
      actor: by.actor,
      receptionistId,
      subjectId: id,
      action,
      surface: by.via,
      via: by.via,
      ...(by.client === undefined ? {} : { client: by.client }),
      ...(by.tokenId === undefined ? {} : { tokenId: by.tokenId }),
    });

  /** One change to a peer that is there, with its audit row, in one transaction. */
  const change = (
    home: HomePath,
    slug: Slug,
    action: A2aPeerAction,
    by: ChangeBy,
    run: (tx: Store, at: string) => Promise<AgentPeer | undefined>,
    missing: string,
  ) =>
    opened(home, slug, (store) =>
      store.transaction(async (tx) => {
        const peer = await run(tx, new Date().toISOString());
        if (peer === undefined) return { ok: false as const, reason: missing };
        await audited(tx, store.receptionistId, action, peer.id, by);
        return { ok: true as const, peer: toRow(peer) };
      }),
    );

  /** A person at the terminal, or the approval one gave there (D41). */
  const refused = (by: ChangeBy) =>
    by.via === 'cli' && by.confirmedVia === 'prompt'
      ? undefined
      : {
          ok: false as const,
          reason: 'this needs a person to confirm it in an interactive terminal; nothing changed.',
        };

  return {
    async list(home, slug) {
      const peers = (await readReceptionistFile(home, slug, listAgentPeers)).map(toRow);
      return { peers, card: (await cardAddress(home, slug)) ?? null };
    },
    add: async (home, { slug, label }, by) =>
      refused(by) ??
      change(
        home,
        slug,
        'added',
        by,
        (tx, at) => addAgentPeer(tx, label, at),
        `a receptionist has at most ${MAX_AGENT_PEERS} peers; remove one first. Nothing changed.`,
      ),
    rotate: async (home, { slug, peer }, by) =>
      refused(by) ?? change(home, slug, 'rotated', by, (tx, at) => rotateAgentPeer(tx, peer, at), UNKNOWN_PEER),
    remove: (home, { slug, peer }, by) =>
      change(home, slug, 'removed', by, (tx, at) => removeAgentPeer(tx, peer, at), UNKNOWN_PEER),
    makeToken: (home, { slug, peer }, by) =>
      opened(home, slug, (store) =>
        store.transaction(async (tx) => {
          const made = await makeAgentToken(tx, peer);
          if (!made.ok) {
            return {
              ok: false as const,
              reason:
                made.reason === 'unknown'
                  ? UNKNOWN_PEER
                  : `that peer has its token, and a token is shown once. To replace it, run cardea a2a peers rotate ${slug} ${peer} and then this again.`,
            };
          }
          await audited(tx, store.receptionistId, 'token_made', peer, by);
          return { ok: true as const, token: made.token, peer: toRow(made.peer) };
        }),
      ),
  };
}

/** A receptionist that agents should reach and cannot, for `cardea doctor`. */
export async function agentChannelFindings(home: HomePath): Promise<DoctorFinding[]> {
  const system = await openSystemStore(home);
  const findings: DoctorFinding[] = [];
  try {
    const address = (await system.installSettings())[PUBLIC_BASE_URL_KEY];
    for (const { slug, state } of await system.listReceptionists()) {
      if (state !== 'ready') continue;
      try {
        const { connected, peers } = await readReceptionistFile(home, slug, async (db) => ({
          connected: ((await readSettings(db)).document.channels ?? []).some(({ id }) => id === A2A_CHANNEL_ID),
          peers: await listAgentPeers(db),
        }));
        if (!connected) continue;
        if (address === undefined || address === '') {
          findings.push({
            level: 'fail',
            message: `${slug} ${A2A_CHANNEL_ID}: no other agent can reach it, because this install has no public address; its card is not served.`,
            fix: 'Set an https address of your own with cardea settings install set public_base_url, or choose the free fixed address with cardea public-address fixed; then start Cardea again.',
          });
        } else if (!peers.some((peer) => peer.state === 'active')) {
          findings.push({
            level: 'warn',
            message: `${slug} ${A2A_CHANNEL_ID}: no agent has a token, so every request is refused.`,
            fix: `Run cardea a2a peers add ${slug} <label>, then cardea a2a peers token ${slug} <peer-id>.`,
          });
        } else {
          findings.push({ level: 'ok', message: `${slug} ${A2A_CHANNEL_ID}: agents with a token can reach it.` });
        }
      } catch {
        // A receptionist that cannot open is reported by its own check.
      }
    }
  } finally {
    await system.close();
  }
  return findings;
}
