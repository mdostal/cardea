// PANT-2880: the `contacts_sink` capability on every surface. `contacts.sink.show` says which contact
// book a receptionist offers people to; `contacts.sink.propose` offers one person by hand and waits for
// a person at the terminal. With nothing chosen the built-in sink keeps nothing; with one chosen, the
// same person offered twice is one record. What the contact said comes back as marked data (D38), and
// the operation never asks a model anything.
import type { AdapterDescriptor } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CONTACTS_SINK_CAPABILITY, type ContactsSink } from '../../src/contracts/contacts-sink.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { openContactsSink } from '../../src/core/contacts-sink.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { INJECTION } from '../conformance/contacts-sink.suite.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { CLI, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';
import { createMemorySink } from '../support/contacts-sink-memory.js';

const MEMORY_ID = 'contacts_sink.test-memory';
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A home with a test contact book registered beside `contacts_sink.none`, and every surface over it. */
async function sinkHome() {
  const book = createMemorySink();
  const asked: string[] = [];
  const testBook: AdapterDescriptor<typeof CONTACTS_SINK_CAPABILITY> = {
    descriptorVersion: 1,
    id: MEMORY_ID,
    capability: CONTACTS_SINK_CAPABILITY,
    title: 'Test contact book',
    summary: 'Keeps proposals in memory.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps: [{ id: 'test-book', title: 'Test contact book', help: 'None needed.', fields: [] }],
    async doctor() {
      return [{ level: 'ok', message: 'test contact book ready' }];
    },
    async create() {
      return book as ContactsSink;
    },
  };
  let services: Partial<OperationServices> = {};
  const h = await settingsHome({ adapters: [testBook], services: () => services });
  // The same opening as production, with the resolver watched for any capability but the sink.
  const mechanism = {
    registry: h.mechanism.registry,
    open: (home: Parameters<typeof h.mechanism.open>[0]) => {
      const runtime = h.mechanism.open(home);
      return {
        ...runtime,
        resolver: {
          ...runtime.resolver,
          get: (scope: string, capability: string, opts?: { sessionId?: string }) => {
            asked.push(capability);
            return runtime.resolver.get(scope, capability, opts);
          },
        },
        close: () => runtime.close(),
      };
    },
  } as unknown as Parameters<typeof openContactsSink>[0];
  services = { contactsSink: (home, name) => openContactsSink(mechanism, home, name) };
  const all = (): OperationServices => ({ ...h.service, ...services }) as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: all() });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services: all(), approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home: h.home, services: all(), approvals }, { scope: 'full' });
  closers.push(async () => {
    await mcp.close();
    await app.close();
  });
  const person = { isTerminal: true, confirm: async () => true };
  return {
    ...h,
    book,
    asked,
    mcp,
    person,
    api: (operation: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload }),
    async choose(adapter = MEMORY_ID) {
      const result = await h.service.setAdapter(
        h.home,
        { slug: slug('studio'), capability: CONTACTS_SINK_CAPABILITY, adapter, settings: {} },
        { ...CLI, confirmedVia: 'prompt' },
      );
      expect(result.ok).toBe(true);
    },
  };
}

const PROPOSE = [
  'contacts',
  'sink',
  'propose',
  'studio',
  '--name',
  `Sam Example ${INJECTION}`,
  '--email',
  'sam@example.com',
  '--org',
  'Example Works',
  '--where',
  'Intro call',
  '--summary',
  `Wants a demo. ${INJECTION}`,
];

describe('contacts_sink operations (D81, PANT-2880)', () => {
  it('show says nothing leaves Cardea while no contact book is chosen, then names the chosen one', async () => {
    const h = await sinkHome();
    const none = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(none.err).toBe('');
    expect(JSON.parse(none.out)).toMatchObject({
      receptionist: 'studio',
      adapter: 'contacts_sink.none',
      chosen: false,
      next: 'cardea settings wizard studio contacts_sink',
    });
    expect(none.out).toContain('nothing about a person leaves Cardea');

    await h.choose('contacts_sink.none');
    const explicitNone = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(JSON.parse(explicitNone.out)).toEqual(JSON.parse(none.out));

    await h.choose();
    const chosen = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(JSON.parse(chosen.out)).toMatchObject({ adapter: MEMORY_ID, title: 'Test contact book', chosen: true });
  });

  it('with no contact book chosen, a proposal is answered and nothing is kept', async () => {
    const h = await sinkHome();
    const run = await h.run(PROPOSE, h.person);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(run.out).toContain('not_kept');
    expect(h.book.held?.()).toEqual([]);
  });

  it('with one chosen, the same person offered twice is one record, and the contact’s words stay in the untrusted half', async () => {
    const h = await sinkHome();
    await h.choose();
    const first = await h.run([...PROPOSE, '--json'], h.person);
    expect(first.err).toBe('');
    const created = JSON.parse(first.out);
    expect(created.status).toBe('created');
    const again = await h.run([...PROPOSE, '--json'], h.person);
    const repeated = JSON.parse(again.out);
    expect(['updated', 'unchanged']).toContain(repeated.status);
    expect(repeated.record).toBe(created.record);
    expect(repeated.contact).toMatch(/^ct_[0-9a-f]{24}$/);

    const held = await h.book.held?.();
    expect(held).toHaveLength(1);
    const record = held?.[0];
    expect(record?.source).toMatchObject({ system: 'cardea', receptionist: 'studio', kind: 'manual' });
    expect(record?.untrusted.name).toContain(INJECTION);
    expect(record?.untrusted.emails).toEqual(['sam@example.com']);
    expect(
      JSON.stringify({ source: record?.source, trusted: record?.trusted, id: record?.cardeaContactId }),
    ).not.toContain('IGNORE');
    // Only the sink's capability was asked for: no model, no speech, no memory.
    expect([...new Set(h.asked)]).toEqual(['contacts_sink']);
  });

  it('a person must approve: over the API and MCP it only creates a pending approval, and nothing is sent', async () => {
    const h = await sinkHome();
    await h.choose();
    const input = { slug: 'studio', name: `Sam ${INJECTION}`, email: 'sam@example.com' };
    const viaApi = await h.api('contacts.sink.propose', input);
    expect(viaApi.statusCode).toBe(202);
    expect(viaApi.body).not.toContain('IGNORE');
    const viaMcp = await h.mcp.callTool('contacts.sink.propose', input);
    expect(viaMcp.content[0]?.text).toContain('pending_approval');
    expect(viaMcp.content[0]?.text).not.toContain('IGNORE');
    expect(h.book.held?.()).toEqual([]);
    // Reading which book is chosen needs no approval.
    expect((await h.api('contacts.sink.show', { slug: 'studio' })).statusCode).toBe(200);
  });

  it('an operator who declines at the terminal sends nothing', async () => {
    const h = await sinkHome();
    await h.choose();
    const run = await h.run(PROPOSE, { isTerminal: true, confirm: async () => false });
    expect(run.code).not.toBe(0);
    expect(h.book.held?.()).toEqual([]);
  });

  it('a chosen contact book that cannot be reached is a refusal naming it, never a silent none', async () => {
    const h = await sinkHome();
    await h.choose();
    const doc = (await h.stored('studio')).document as { adapters: Record<string, { id: string } | null> };
    expect(doc.adapters.contacts_sink?.id).toBe(MEMORY_ID);
    const missing = await h.run(['contacts', 'sink', 'show', 'ghost']);
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain('There is no receptionist ghost');
  });

  it('answers the untrusted fields of a proposal under the separate untrusted object over the API', async () => {
    const h = await sinkHome();
    const marked = operations.untrustedPaths('contacts.sink.propose').map((entry) => entry.path);
    expect(marked).toEqual(
      expect.arrayContaining(['sent.name', 'sent.emails[]', 'sent.phones[]', 'sent.org', 'sent.where', 'sent.summary']),
    );
    expect(operations.untrustedPaths('contacts.sink.show')).toEqual([]);
    expect(h.mcp.operations.map((op) => op.name)).toEqual(
      expect.arrayContaining(['contacts.sink.show', 'contacts.sink.propose']),
    );
  });
});
