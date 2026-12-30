// Set-up for reading several receptionists at once (PANT-3747): the real registry behind `receptionist.list`, phone
// calls written the way the call host writes them, and a caller limited to some receptionists. Fictional numbers only.
import { type CallWrite, recordMissedCall } from '../../src/calls/sqlite-store.js';
import { coreServices } from '../../src/core/init.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { bindOperations } from '../../src/operations/registry.js';
import type { OperationScope } from '../../src/operations/types.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';
import { callWithMessage, type Fixture, facts, message, recordsServices } from './fixtures.js';

/** A home with these receptionists; each value is the company it is for. */
export async function homeAcross(brands: Record<string, string>): Promise<Fixture> {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close().catch(() => undefined));
  const slugs: Record<string, Slug> = {};
  for (const [name, brand] of Object.entries(brands)) {
    slugs[name] = (await addReceptionist(home, registry, name, { brand })).slug;
  }
  const stores = new ReceptionistStores(home, registry);
  onCleanup(() => stores.closeAll());
  const services = { ...recordsServices(stores), listReceptionists: coreServices.listReceptionists };
  return { home, registry, stores, slugs, services };
}

/** Runs an operation as a caller; with receptionists or scopes, as a token limited to them, at the surface's own gate. */
export type Ask = (name: string, input: unknown) => Promise<unknown>;

export function asking(f: Fixture, receptionists?: string[], scopes?: OperationScope[]): Ask {
  const ctx = createOperationContext({ home: f.home, via: 'api', services: f.services });
  if (receptionists === undefined && scopes === undefined) return (name, input) => operations.invoke(ctx, name, input);
  const bound = bindOperations(operations, {
    id: 'tok_test',
    scopes: scopes ?? ['read', 'read_sensitive'],
    receptionists: receptionists ?? 'all',
  });
  return (name, input) => bound.invoke(ctx, name, input);
}

export const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

export interface PhoneCall {
  id: string;
  minute: number;
  contact: string;
  from?: string | null;
  line?: string;
  /** Leaves a message under this name. */
  name?: string;
  summary?: string;
}

/** One finished phone call; with a `name` it left a message. */
export function phoneCall(call: PhoneCall): CallWrite {
  const { message: _message, ...bare } = callWithMessage(1);
  return {
    ...bare,
    callId: call.id,
    contactId: call.contact,
    endedAt: at(call.minute),
    summary: call.summary ?? 'The caller asked for a call back.',
    facts: facts({ startedAt: at(call.minute - 1), channelId: 'channel.phone-plivo' }),
    outcome: { kind: 'ended', why: 'completed' },
    ...(call.from === undefined
      ? {}
      : { ends: { from: call.from, ...(call.line === undefined ? {} : { line: call.line }) } }),
    ...(call.name === undefined
      ? {}
      : {
          outcome: { kind: 'message_taken', messageId: `m-${call.id}`, why: 'caller_chose' },
          message: message(1, {
            id: `m-${call.id}`,
            contactId: call.contact,
            callerName: call.name,
            createdAt: at(call.minute),
          }),
        }),
  };
}

export async function missedCall(f: Fixture, name: string, id: string, minute: number, contact: string) {
  await recordMissedCall(await f.stores.get(f.slugs[name] as Slug), {
    callId: id,
    contactId: contact,
    kind: 'busy',
    startedAt: at(minute),
    endedAt: at(minute),
    channelId: 'channel.phone-plivo',
    ends: { from: '+14155550188' },
  });
}
