// Shared set-up for the data-handling tests: one home with the receptionist `studio`, its built-in
// memory, calls written the way the call host writes them, and the operations run as at a terminal.
// Names, addresses and numbers are placeholders (example domains, the fictional number range).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeGraph, MemoryCapability } from '@cardea/conversation';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { createProgram } from '../../src/cli/program.js';
import { openDataHandling } from '../../src/core/data-handling.js';
import { type AdapterMechanism, createAdapterMechanism, instanceServices } from '../../src/core/main.js';
import type { ErasersByChannel } from '../../src/data-handling/recordings.js';
import type { DataHandlingAccess } from '../../src/data-handling/types.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { writeAudit } from '../../src/log/audit.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { callWithMessage, type Fixture, facts, homeWith } from '../calls-store/fixtures.js';
import { onCleanup } from '../store/fixtures.js';

export const PHONE = '+15555550123';
export const OTHER_PHONE = '+15555550177';
export const NAME = 'Jordan Placeholder';
export const RARE_WORD = 'zirconquartz';
export const BY = { actor: 'operator', via: 'cli' } as const;

export interface Rig extends Fixture {
  slug: Slug;
  dir: string;
  store: ReceptionistStore;
  salt: string;
  mechanism: AdapterMechanism;
  memory: MemoryCapability;
  graph: KnowledgeGraph;
  services: OperationServices;
  contactId(phone: string): string;
  open(opts?: { now?: Date; erasers?: ErasersByChannel }): Promise<DataHandlingAccess>;
  /** Runs `cardea <args>` at a terminal where the person types `answer` to every question. */
  cli(args: string[], answer?: string): Promise<{ out: string; err: string; code: number; asked: string[] }>;
}

export async function rig(
  opts: { adapters?: Parameters<typeof createAdapterMechanism>[0]; others?: string[] } = {},
): Promise<Rig> {
  const f = await homeWith(['studio', ...(opts.others ?? [])]);
  const slug = f.slugs.studio as Slug;
  const store = await f.stores.get(slug);
  const salt = await ensureContactSalt(store);
  const mechanism = createAdapterMechanism({ env: {}, ...opts.adapters });
  const runtime = mechanism.open(f.home);
  onCleanup(() => runtime.close());
  const selected = await runtime.resolver.get(slug, 'memory');
  if (!selected.ok) throw new Error(selected.reason);
  const memory = selected.instance as MemoryCapability;
  const services: OperationServices = { ...instanceServices({}, mechanism), callRecords: f.services.callRecords };
  return {
    ...f,
    slug,
    dir: join(f.home, 'receptionists', slug),
    store,
    salt,
    mechanism,
    memory,
    graph: memory.graph?.('operator') as KnowledgeGraph,
    services,
    contactId: (phone) => contactIdFor(salt, 'phone', phone),
    open: ({ now, erasers } = {}) =>
      openDataHandling(
        { ...mechanism, ...(now ? { now: () => now } : {}), ...(erasers ? { erasers } : {}) },
        f.home,
        slug,
      ),
    async cli(args, answer = 'yes') {
      const result = { out: '', err: '', code: 0, asked: [] as string[] };
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: f.home },
        isTerminal: true,
        ask: async (question) => {
          result.asked.push(question);
          if (answer === 'approve') {
            const code = /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1];
            if (code !== undefined) return code;
          }
          return answer;
        },
        confirm: async (question) => {
          result.asked.push(question);
          return answer === 'yes';
        },
        stdout: (text) => {
          result.out += text;
        },
        stderr: (text) => {
          result.err += text;
        },
        setExitCode: (code) => {
          result.code = code;
        },
      }).exitOverride();
      await program.parseAsync(args, { from: 'user' });
      return result;
    },
  };
}

/** One call of `phone` with transcript, events, a remembered summary and an audit row, and a message when asked. */
export async function call(
  r: Rig,
  n: number,
  phone: string,
  opts: { endedAt?: string; message?: boolean; recordingId?: string; channelId?: string; text?: string } = {},
): Promise<string> {
  const contactId = r.contactId(phone);
  const made = callWithMessage(n);
  const endedAt = opts.endedAt ?? made.endedAt;
  const text = opts.text ?? 'I would like a call back.';
  const { message, ...bare } = made;
  await recordCall(
    r.store,
    {
      ...bare,
      contactId,
      endedAt,
      summary: `Summary: ${text}`,
      ...(opts.message && message ? { message: { ...message, contactId, callbackNumber: phone, note: text } } : {}),
      facts: facts({
        ...(opts.channelId === undefined ? {} : { channelId: opts.channelId }),
        ...(opts.recordingId === undefined
          ? {}
          : { recordingMode: 'audio' as const, audioRecordingId: opts.recordingId }),
        turns: [
          { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
          { idx: 1, role: 'party', text },
        ],
      }),
    },
    'system',
    async (tx, callId) => {
      await tx.run(
        `insert into call_events (call_id, seq, at, type, data_json, untrusted_json) values (?, 1, ?, 'turn.committed', '{}', ?)`,
        [callId, endedAt, JSON.stringify({ text })],
      );
    },
  );
  await r.memory.put(
    `call/${made.callId}`,
    { callId: made.callId, summary: text },
    { contact: { contactId, assurance: 'carrier_attested' }, provenance: 'summary' },
  );
  return made.callId;
}

/** A person node with a phone and an email key, three interactions and a note about them. */
export async function person(
  r: Rig,
  opts: { id: string; name?: string; phone: string; email?: string; relation?: string },
): Promise<void> {
  await r.graph.upsertNode({
    id: opts.id,
    kind: 'person',
    title: opts.name ?? NAME,
    props: opts.relation === undefined ? {} : { operator_relation: opts.relation },
  });
  await r.graph.setKeys(opts.id, [
    { kind: 'phone', value: opts.phone },
    ...(opts.email === undefined ? [] : [{ kind: 'email' as const, value: opts.email }]),
  ]);
}

export async function interactions(r: Rig, id: string, phone: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await r.graph.upsertNode({
      id: `${id}-seen-${i}`,
      kind: 'interaction',
      title: `Met ${NAME}`,
      body: `Talked about ${RARE_WORD}`,
      contactId: r.contactId(phone),
    });
    await r.graph.link({
      from: `${id}-seen-${i}`,
      to: id,
      rel: 'about',
      visibility: 'private',
      provenance: 'operator',
    });
  }
}

export async function takeoverRow(r: Rig, callId: string): Promise<void> {
  await writeAudit(r.store, {
    kind: 'takeover_action',
    actor: 'operator',
    receptionistId: r.store.receptionistId,
    sessionId: callId,
    action: 'say',
  });
}

export function localRecording(r: Rig, name: string): string {
  const dir = join(r.dir, 'recordings');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  writeFileSync(path, 'audio', { mode: 0o600 });
  return path;
}

export const rows = async (r: Rig, table: string): Promise<number> =>
  Number((await r.store.get<{ n: number }>(`select count(*) as n from ${table}`))?.n);

/** Every file under `dir` as bytes read as latin1. */
export function bytesUnder(dir: string): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? bytesUnder(path) : [{ path, text: readFileSync(path).toString('latin1') }];
  });
}

export async function retentionSettings(r: Rig, periods: Record<string, number>): Promise<void> {
  for (const [key, days] of Object.entries(periods)) {
    const result = await r.services.setSetting(
      r.home,
      { slug: r.slug, key: `retention.${key}`, value: String(days) },
      { ...BY, confirmedVia: 'prompt' },
    );
    if (!result.ok) throw new Error(result.reason);
  }
}
