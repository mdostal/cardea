// PANT-2882: `contacts_sink.rolodex` against a real `rolodex serve`, started by the test in this process
// on 127.0.0.1 with an in-memory database. It needs a built Rolodex checkout, so it runs only when
// CARDEA_ROLODEX_DIR names one (`npm ci && npx tsc` there); without it every test here is skipped.
//
//   CARDEA_ROLODEX_DIR=/path/to/rolodex npx vitest run apps/receptionist/test/adapters/contacts-sink/rolodex.live.test.ts
//
// Rolodex differs from the suite where this sink cannot close the gap from Cardea's side; those tests are
// expected to fail (`it.fails`, KNOWN_GAPS in test/support/contacts-sink-rolodex.ts) and say why. Each one
// starts passing, and so fails here, once Rolodex changes. The default run checks the same against a fake.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Secret } from '@cardea/conversation';
import * as vitest from 'vitest';
import {
  contactsSinkRolodex,
  createRolodexSink,
  type RolodexSettings,
  rolodexSignature,
} from '../../../src/adapters/contacts-sink/rolodex.js';
import { sendRow } from '../../../src/contacts-outbox/send.js';
import { enqueue, getRow, listRows } from '../../../src/contacts-outbox/store.js';
import type { ContactInteraction, ContactProposal, ContactsSink } from '../../../src/contracts/contacts-sink.js';
import { openInstallMemoryStore } from '../../../src/store/install-memory-store.js';
import { contactsSinkConformance, INJECTION, proposalOf } from '../../conformance/contacts-sink.suite.js';
import { makeHome, onCleanup } from '../../store/fixtures.js';
import { asProposal, type HeldContact, perInstall, withKnownGaps } from '../../support/contacts-sink-rolodex.js';

const { describe, expect, it, afterAll } = vitest;
const DIR = process.env.CARDEA_ROLODEX_DIR;
const live = describe.skipIf(DIR === undefined || DIR === '');

const HOST_TOKEN = 'rolodex-host-token-live-0123456789';
const CALLER_TOKEN = 'cardea-acme-caller-token-0123456789';
const INSTALL = 'acme';
/** A second install with its own caller, for the conformance tests that offer from two installs. */
const OTHER = { install: 'other', token: 'cardea-other-caller-token-0123456789' };
const SCOPE = {
  read: [INSTALL, OTHER.install].map((id) => ({ kind: 'client', id })),
  write: { kind: 'client', id: INSTALL },
};

interface Rolodex {
  url: string;
  /** Calls one operation as the Rolodex operator (the host token), as `rolodex` review does. */
  operator(op: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }>;
  close(): Promise<void>;
}

const servers = new Set<Rolodex>();
afterAll(async () => {
  await Promise.all([...servers].map((s) => s.close()));
});

/** Starts one `rolodex serve` with Cardea's installs as callers; `autoAccept` publishes their writes at once. */
async function startRolodex(opts: { autoAccept?: boolean; port?: number } = {}): Promise<Rolodex> {
  const { createServeServer } = (await import(`${DIR}/dist/serve/server.js`)) as {
    createServeServer(o: Record<string, unknown>): Server;
  };
  const { Store } = (await import(`${DIR}/dist/lib/store.js`)) as { Store: new (path: string) => unknown };
  const installs = [{ install: INSTALL, token: CALLER_TOKEN }, OTHER];
  const server = createServeServer({
    store: new Store(':memory:'),
    token: HOST_TOKEN,
    callers: installs.map(({ install, token }) => ({
      id: `cardea-${install}`,
      token,
      read: [`client:${install}`],
      write: `client:${install}`,
    })),
    version: 'test',
    log: () => {},
    grants: opts.autoAccept
      ? Object.fromEntries(installs.map(({ install }) => [`cardea-${install}`, [`client:${install}`]]))
      : {},
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let closing: Promise<void> | undefined;
  const rolodex: Rolodex = {
    url,
    async operator(op, payload) {
      const body = JSON.stringify({ ...payload, caller: 'operator' });
      const scopes = JSON.stringify(SCOPE);
      const ts = String(Date.now());
      const path = `/v1/${op}`;
      const response = await fetch(`${url}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${HOST_TOKEN}`,
          'x-rolodex-scopes': scopes,
          'x-rolodex-ts': ts,
          'x-rolodex-sig': rolodexSignature(HOST_TOKEN, { path, body, scopes, ts }),
        },
        body,
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        servers.delete(rolodex);
      })),
  };
  servers.add(rolodex);
  return rolodex;
}

const settings = (url: string): RolodexSettings => ({ mode: 'serve', url, scope: `client:${INSTALL}` });

function storage() {
  const map = new Map<string, string>();
  return { get: async (k: string) => map.get(k), set: async (k: string, v: string) => void map.set(k, v) };
}

/** Reads one contact back as the Rolodex operator. */
async function readBack(rolodex: Rolodex, id: string) {
  const got = await rolodex.operator('get', { id });
  expect(got.status).toBe(200);
  return got.body as { contact: HeldContact | null; interactions: { summary?: string; channel?: string }[] };
}

/** Each install's sink on a fresh auto-accepting Rolodex, with `held()` read back from Rolodex itself. */
async function conformant(): Promise<ContactsSink> {
  const rolodex = await startRolodex({ autoAccept: true });
  const ids = new Set<string>();
  const sink = perInstall((n) => {
    const own = n === 0 ? { install: INSTALL, token: CALLER_TOKEN } : OTHER;
    if (n > 1) throw new Error('the live test has two installs');
    const installSink = createRolodexSink({
      settings: { mode: 'serve', url: rolodex.url, scope: `client:${own.install}` },
      token: Secret.of(own.token),
      storage: storage(),
    });
    return {
      ...installSink,
      async propose(proposal) {
        const result = await installSink.propose(proposal);
        if (result.status !== 'not_kept') ids.add(result.id);
        return result;
      },
    };
  });
  return {
    ...sink,
    async held() {
      const held: ContactProposal[] = [];
      for (const id of ids) {
        const { contact } = await readBack(rolodex, id);
        if (contact) held.push(asProposal(contact));
      }
      return held;
    },
  };
}

live('contacts_sink.rolodex against rolodex serve', () => {
  contactsSinkConformance(
    {
      id: contactsSinkRolodex.id,
      create: conformant,
      dispose: async () => {
        await Promise.all([...servers].map((s) => s.close()));
      },
    },
    withKnownGaps(vitest),
  );

  it('offers a meeting contact with a LinkedIn profile and the conversation; once accepted, Rolodex has both', async () => {
    const rolodex = await startRolodex();
    const sink = createRolodexSink({
      settings: settings(rolodex.url),
      token: Secret.of(CALLER_TOKEN),
      storage: storage(),
    });
    const base = proposalOf();
    const proposal: ContactProposal = {
      ...base,
      untrusted: {
        ...base.untrusted,
        handles: [{ kind: 'linkedin', value: 'https://www.linkedin.com/in/sam-example' }],
      },
    };
    const offered = await sink.propose(proposal);
    expect(offered.status).toBe('created');
    if (offered.status === 'not_kept') throw new Error('not kept');

    // Nothing is in the operator's Rolodex until they accept it.
    expect((await readBack(rolodex, offered.id)).contact).toBeNull();
    const interaction: ContactInteraction = {
      source: proposal.source,
      cardeaContactId: proposal.cardeaContactId,
      untrusted: { summary: `Asked for pricing. ${INJECTION}` },
      trusted: { outcome: 'booked' },
    };
    // Rolodex cannot place a conversation on a contact nobody accepted yet: the outbox tries again later.
    await expect(sink.log(interaction)).rejects.toThrow(/log answered 404/);

    const queue = await rolodex.operator('reviews', {});
    const items = (queue.body.items ?? []) as { id: string }[];
    expect(items.map((i) => i.id)).toEqual([offered.id]);
    const accepted = await rolodex.operator('review', { id: offered.id, action: 'accept' });
    expect(accepted.status).toBe(200);

    expect(await sink.log(interaction)).toEqual({ status: 'logged' });
    for (const item of ((await rolodex.operator('reviews', {})).body.items ?? []) as { id: string }[]) {
      expect((await rolodex.operator('review', { id: item.id, action: 'accept' })).status).toBe(200);
    }

    const { contact, interactions } = await readBack(rolodex, offered.id);
    if (!contact) throw new Error('not in Rolodex');
    expect(contact.handles).toEqual([{ kind: 'linkedin', value: 'https://www.linkedin.com/in/sam-example' }]);
    expect(contact.emails).toEqual(['sam@example.com']);
    expect(contact.phones).toEqual(['+15555550123']);
    expect(contact.source).toMatchObject({ system: 'cardea', install: base.source.install, kind: 'meeting' });
    // What the guest said is held as labelled guest text, never as the operator's own words.
    expect(contact.untrusted?.name).toMatchObject({ value: base.untrusted.name, trust: 'untrusted' });
    expect(contact.untrusted?.summary).toMatchObject({ value: base.untrusted.summary, trust: 'untrusted' });
    expect(contact.untrusted?.met?.where).toMatchObject({ value: 'Google Meet: Example Works intro' });
    expect(contact).not.toHaveProperty('name');
    expect(contact.tags).toEqual(expect.arrayContaining(['cardea', 'cardea-level:known', 'cardea-outcome:booked']));
    expect(JSON.stringify(contact)).not.toContain('internal vetting reason');
    expect(interactions).toHaveLength(1);
    // Rolodex keeps a conversation's summary unlabelled, so it holds Cardea's words, never the guest's.
    expect(interactions[0]?.summary).toBe('A meeting through Cardea; outcome: booked.');
    expect(JSON.stringify(interactions)).not.toContain('pricing');
  });

  it('leaves the outbox row failed while Rolodex is down, and sends it once Rolodex is back', async () => {
    const first = await startRolodex({ autoAccept: true });
    const port = Number(new URL(first.url).port);
    await first.close();

    const db = await openInstallMemoryStore(makeHome());
    onCleanup(() => db.close());
    const sink = createRolodexSink({
      settings: settings(first.url),
      token: Secret.of(CALLER_TOKEN),
      storage: storage(),
    });
    const queued = await enqueue(db, { receptionistId: 'rc-1', proposal: proposalOf(), at: '2026-12-18T10:00:00Z' });
    if (queued.status !== 'queued') throw new Error('not queued');
    const now = () => '2026-12-18T10:05:00Z';
    const row = await getRow(db, 'rc-1', queued.id);
    if (!row) throw new Error('no row');

    const failed = await sendRow(db, row, sink, contactsSinkRolodex.id, now);
    expect(failed).toEqual({ id: queued.id, result: 'failed', error: 'sink_error: RolodexUnreachable' });
    const held = await getRow(db, 'rc-1', queued.id);
    expect(held?.state).toBe('failed');

    const back = await startRolodex({ autoAccept: true, port });
    const sent = await sendRow(db, held ?? row, sink, contactsSinkRolodex.id, now);
    expect(sent).toMatchObject({ result: 'sent', status: 'created' });
    expect((await getRow(db, 'rc-1', queued.id))?.state).toBe('sent');
    const rows = JSON.stringify(await listRows(db, 'rc-1', {}));
    expect(rows).not.toContain(CALLER_TOKEN);
    expect(rows).not.toContain(HOST_TOKEN);
    await back.close();
  });

  it('takes back what it offered: a pending proposal is withdrawn and an accepted card deleted (PANT-3057)', async () => {
    const rolodex = await startRolodex();
    const sink = createRolodexSink({
      settings: settings(rolodex.url),
      token: Secret.of(CALLER_TOKEN),
      storage: storage(),
    });
    const target = { install: proposalOf().source.install, cardeaContactId: proposalOf().cardeaContactId };
    const pending = await sink.propose(proposalOf());
    if (pending.status === 'not_kept') throw new Error('not kept');
    expect(await sink.forget(target)).toEqual({ removed: 1, failed: 0 });
    expect((await rolodex.operator('reviews', {})).body.items).toEqual([]);

    const offered = await sink.propose(proposalOf());
    expect(offered.status).toBe('created');
    if (offered.status === 'not_kept') throw new Error('not kept');
    expect((await rolodex.operator('review', { id: offered.id, action: 'accept' })).status).toBe(200);
    expect((await readBack(rolodex, offered.id)).contact).not.toBeNull();
    expect(await sink.forget(target)).toEqual({ removed: 1, failed: 0 });
    expect((await readBack(rolodex, offered.id)).contact).toBeNull();
    expect(await sink.forget(target)).toEqual({ removed: 0, failed: 0 });
  });

  it('cannot delete a card the operator has since changed, so forget reports it failed and keeps it to retry', async () => {
    const rolodex = await startRolodex({ autoAccept: true });
    const sink = createRolodexSink({
      settings: settings(rolodex.url),
      token: Secret.of(CALLER_TOKEN),
      storage: storage(),
    });
    const offered = await sink.propose(proposalOf());
    if (offered.status === 'not_kept') throw new Error('not kept');
    const interaction = {
      contactId: offered.id,
      at: '2026-12-18T11:00:00Z',
      summary: 'Called back.',
      channel: 'phone',
    };
    expect((await rolodex.operator('log', { interaction })).status).toBe(200);
    const target = { install: proposalOf().source.install, cardeaContactId: proposalOf().cardeaContactId };
    expect(await sink.forget(target)).toEqual({ removed: 0, failed: 1 });
    // Still there, and still in the sink's ledger for the next try.
    expect((await readBack(rolodex, offered.id)).contact).not.toBeNull();
    expect(await sink.forget(target)).toEqual({ removed: 0, failed: 1 });
  });
});
