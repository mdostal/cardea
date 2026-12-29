// A home with a test contact book registered beside `contacts_sink.none`, and every surface over it
// (PANT-2880, PANT-2881): the CLI, the operator API and MCP, with the resolver watched for any
// capability but the sink. Used by the contacts_sink and contacts outbox tests.
import type { AdapterDescriptor } from '@cardea/conversation';
import { expect } from 'vitest';
import { z } from 'zod';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import { CONTACTS_SINK_CAPABILITY, type ContactsSink } from '../../src/contracts/contacts-sink.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { openContactsSink } from '../../src/core/contacts-sink.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { CLI, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';
import { createMemorySink } from './contacts-sink-memory.js';

export const MEMORY_ID = 'contacts_sink.test-memory';
const closers: (() => Promise<void>)[] = [];
fixtureCleanup(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A home with a test contact book registered beside `contacts_sink.none`, and every surface over it. */
export async function sinkHome(extra: Partial<OperationServices> = {}) {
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
  services = { contactsSink: (home, name) => openContactsSink(mechanism, home, name), ...extra };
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
    approvals,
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
