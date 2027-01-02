// Shared set-up for the call-record tests: a home under TMPDIR with receptionists, their open
// stores, and helpers to write a finished call the way the call host does at call end.
// Fixture text is invented: no real names, numbers or domains.
import { vi } from 'vitest';
import { type CallFacts, type CallWrite, callRecordsFromStores, recordCall } from '../../src/calls/sqlite-store.js';
import type { MessageRecord } from '../../src/contracts/index.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationContext, OperationScope, OperationServices } from '../../src/operations/types.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { HomePath, Slug } from '../../src/store/slug.js';
import { openSystemStore, type SystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';
import { unusedSettingsServices, unusedSetupServices } from '../support/settings-stubs.js';

export interface Fixture {
  home: HomePath;
  registry: SystemStore;
  stores: ReceptionistStores;
  slugs: Record<string, Slug>;
  services: OperationServices;
}

export async function homeWith(names: readonly string[]): Promise<Fixture> {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close().catch(() => undefined));
  const slugs: Record<string, Slug> = {};
  for (const name of names) slugs[name] = (await addReceptionist(home, registry, name)).slug;
  const stores = new ReceptionistStores(home, registry);
  onCleanup(() => stores.closeAll());
  return { home, registry, stores, slugs, services: recordsServices(stores) };
}

/** Services with the real `callRecords`; the rest are unused stubs. */
export function recordsServices(stores: ReceptionistStores): OperationServices {
  const records = callRecordsFromStores(stores);
  const unused = async (): Promise<never> => {
    throw new Error('not used in call-record tests');
  };
  return {
    initInstance: vi.fn(unused),
    createReceptionist: vi.fn(unused),
    receptionistStatus: vi.fn(unused),
    doctor: vi.fn(unused),
    rotateOperatorToken: vi.fn(unused),
    listReceptionists: vi.fn(unused),
    listAdapters: vi.fn(unused),
    showAdapter: vi.fn(unused),
    checkAdapter: vi.fn(unused),
    ...unusedSettingsServices,
    settingsWizard: unusedSetupServices.settingsWizard,
    callRecords: (_home, slug) => records(slug),
  };
}

export function context(f: Fixture, scopes?: readonly OperationScope[]): OperationContext {
  return createOperationContext({
    home: f.home,
    via: 'api',
    services: f.services,
    ...(scopes === undefined ? {} : { scopes }),
  });
}

export const invoke = (ctx: OperationContext, name: string, input: unknown) => operations.invoke(ctx, name, input);

export function facts(overrides: Partial<CallFacts> = {}): CallFacts {
  return {
    startedAt: '2026-12-01T10:00:00.000Z',
    channelId: 'phone',
    runtimeId: 'carrier-speech',
    modelId: 'test-model',
    rulesHash: 'rules-0001',
    counters: { turns: 3, guard_trips: 0 },
    recordingState: 'on',
    turns: [
      { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
      { idx: 1, role: 'party', text: 'I would like a call back about a project.' },
      { idx: 2, role: 'assistant', text: 'I will pass that on.' },
    ],
    ...overrides,
  };
}

export function message(n: number, overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: `msg-${String(n).padStart(4, '0')}`,
    contactId: `contact-${n}`,
    callerName: `Example Caller ${n}`,
    callbackNumber: `+1312555${String(100 + (n % 100)).padStart(4, '0')}`,
    reason: 'A project enquiry.',
    note: 'Prefers mornings.',
    summary: 'The caller asked for a call back about a project.',
    summaryProvenance: 'summary',
    createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, n)).toISOString(),
    ...overrides,
  };
}

/** A finished call that took message `n`. */
export function callWithMessage(n: number, overrides: Partial<CallWrite> = {}): CallWrite {
  const m = message(n);
  return {
    callId: `call-${String(n).padStart(4, '0')}`,
    contactId: m.contactId,
    outcome: { kind: 'message_taken', messageId: m.id, why: 'caller_chose' },
    endedAt: m.createdAt,
    facts: facts(),
    message: m,
    summary: m.summary,
    memory: 'remembered',
    ...overrides,
  };
}

export async function seed(f: Fixture, name: string, calls: readonly CallWrite[]): Promise<void> {
  const store = await f.stores.get(f.slugs[name] as Slug);
  for (const call of calls) await recordCall(store, call);
}
