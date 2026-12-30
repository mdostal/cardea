// The message channel conformance suite (c4-channel-message-contract, plan section 4.1): every rule of
// the message contract that an adapter can break. It drives the adapter's parts through a fake
// platform harness the adapter supplies (one file under `message-harnesses/`), never a network. The
// runner (`src/channels/text/runner.ts`) keeps the session rules; this suite checks only what the
// adapter itself must do: translate faithfully, drop its own and automated messages, never carry
// file content or edited text, and stop listening when disposed.
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';
import type { InboundEvent, MessageChannelParts, ThreadRef } from '../../src/contracts/index.js';
import type { SendPermit } from '../../src/contracts/outgoing.js';
import { NotSentError } from '../../src/contracts/send-approvals.js';
import { permitFor, post } from '../support/permits.js';

/**
 * One adapter over its fake platform. Optional methods are what the platform can produce: the
 * console has no own or automated posts and no edits, so those cases hold trivially for it.
 */
export interface MessagePlatformHarness {
  readonly parts: MessageChannelParts;
  /** A thread `deliver` may post to. */
  readonly thread: ThreadRef;
  /** A person writes a direct message; resolves with the platform's reference when it has one. */
  person(text: string, opts?: { attachments?: number }): Promise<string | undefined>;
  /** The receptionist's own account posts. */
  own?(text: string): Promise<void>;
  /** An automated account the platform marks as such posts. */
  automated?(text: string): Promise<void>;
  /** A person edits one of their messages. */
  edit?(messageRef: string, text: string): Promise<void>;
  /** A person deletes one of their messages. */
  delete?(messageRef: string): Promise<void>;
  /** What the receptionist posted on the platform, in order. */
  delivered(): readonly string[];
  /** Disposes the adapter (and anything the harness holds). */
  dispose(): Promise<void>;
}

/** What a harness file under `message-harnesses/` exports as `harness`. */
export interface MessageHarnessFile {
  id: string;
  create(): Promise<MessagePlatformHarness>;
}

/** The case names, so a test can say which case a broken adapter must fail. */
export const MESSAGE_CASES = Object.freeze({
  identity: 'identity kind and assurance are constant',
  own: 'own and automated messages are dropped',
  cap: 'the text cap',
  attachments: 'no attachment content',
  deliver: 'deliver returns a reference',
  edits: 'edited and deleted carry no text',
  progress: 'progress exists only when the feature is declared',
  permit: 'nothing is posted without the permit for exactly this message',
  dispose: 'dispose stops listening and is idempotent',
});

const MESSAGE_KEYS = new Set([
  'type',
  'thread',
  'author',
  'text',
  'messageRef',
  'direct',
  'mention',
  'attachments',
  'mail',
]);
/** A mail channel's metadata (PANT-2937): subject, selected headers, authentication results; no content. */
const MAIL_KEYS = new Set(['subject', 'headers', 'auth']);
const AUTHOR_KEYS = new Set(['id', 'displayName']);
const CHANGE_KEYS = ['messageRef', 'thread', 'type'];
/** Names a fetching method would have; the contract has none, so an adapter must not either. */
const FETCHING = /attach|file|download|fetch|media|url/i;

/** Lets pending callbacks run, a bounded number of times. */
async function ticks(n = 20): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Listens on the parts and keeps what was reported. */
function listening(parts: MessageChannelParts) {
  const events: InboundEvent[] = [];
  const stop = new AbortController();
  const done = parts.listen(async (event) => void events.push(structuredClone(event)), stop.signal);
  return {
    events,
    stop,
    done,
    /** Waits until at least `n` events were reported. */
    async until(n: number): Promise<void> {
      for (let i = 0; i < 500 && events.length < n; i += 1) await ticks(1);
      if (events.length < n) throw new Error(`expected ${n} reported events, got ${events.length}`);
    },
  };
}

export const messageChannelConformance = defineConformance('message channel', (adapter, h: Harness<typeof expect>) => {
  const platform = async () => (await adapter()) as MessagePlatformHarness;

  h.it(MESSAGE_CASES.identity, async () => {
    const p = await platform();
    const before = structuredClone(p.parts.identity);
    h.expect(typeof before.kind).toBe('string');
    h.expect(before.kind.length).toBeGreaterThan(0);
    h.expect(['claimed', 'carrier_attested']).toContain(before.assurance);
    h.expect(typeof before.selfPairing).toBe('boolean');
    h.expect(p.parts.traits.kind).toBe('message');
    h.expect(p.parts.traits.features).toContain('text');
    const l = listening(p.parts);
    await p.person('Hello, I would like to leave a message.');
    await p.person('A second line from someone else.');
    await l.until(2);
    h.expect(p.parts.identity).toEqual(before);
    l.stop.abort();
    await l.done;
  });

  h.it(MESSAGE_CASES.own, async () => {
    const p = await platform();
    const l = listening(p.parts);
    await p.own?.('I am the receptionist and wrote this.');
    await p.automated?.('An automated notice.');
    await p.person('A person wrote this.');
    await l.until(1);
    await ticks();
    h.expect(l.events.map((e) => (e.type === 'message' ? e.text : e.type))).toEqual(['A person wrote this.']);
    l.stop.abort();
    await l.done;
  });

  h.it(MESSAGE_CASES.cap, async () => {
    const p = await platform();
    const max = p.parts.limits.maxTextLength;
    h.expect(Number.isInteger(max) && max >= 1).toBe(true);
    // A message at the platform's own cap is posted whole.
    const whole = 'a'.repeat(Math.min(max, 4000));
    await post(p.parts, p.thread, whole);
    h.expect(p.delivered().at(-1)).toBe(whole);
    // A long inbound message reaches the runner as written: the runner caps it, not the adapter.
    const l = listening(p.parts);
    const long = 'word '.repeat(1800).trim();
    await p.person(long);
    await l.until(1);
    const [event] = l.events;
    h.expect(event?.type === 'message' ? event.text : undefined).toBe(long);
    l.stop.abort();
    await l.done;
  });

  h.it(MESSAGE_CASES.attachments, async () => {
    const p = await platform();
    for (const name of Object.keys(p.parts)) {
      if (typeof (p.parts as unknown as Record<string, unknown>)[name] === 'function') {
        h.expect(name).not.toMatch(FETCHING);
      }
    }
    const l = listening(p.parts);
    await p.person('Two files attached.', { attachments: 2 });
    await l.until(1);
    for (const event of l.events) {
      if (event.type !== 'message') continue;
      h.expect(Number.isInteger(event.attachments) && event.attachments >= 0).toBe(true);
      for (const key of Object.keys(event)) h.expect(MESSAGE_KEYS.has(key)).toBe(true);
      for (const key of Object.keys(event.author)) h.expect(AUTHOR_KEYS.has(key)).toBe(true);
      for (const key of Object.keys(event.mail ?? {})) h.expect(MAIL_KEYS.has(key)).toBe(true);
      h.expect(typeof event.text).toBe('string');
    }
    l.stop.abort();
    await l.done;
  });

  h.it(MESSAGE_CASES.deliver, async () => {
    const p = await platform();
    const first = await post(p.parts, p.thread, 'First reply.');
    const second = await post(p.parts, p.thread, 'Second reply.');
    for (const sent of [first, second]) {
      h.expect(typeof sent.messageRef).toBe('string');
      h.expect(sent.messageRef.length).toBeGreaterThan(0);
    }
    h.expect(first.messageRef).not.toBe(second.messageRef);
    h.expect(p.delivered().slice(-2)).toEqual(['First reply.', 'Second reply.']);
  });

  h.it(MESSAGE_CASES.permit, async () => {
    const p = await platform();
    const { id } = p.thread;
    const text = 'A reply that was checked.';
    const before = p.delivered().length;
    const refused = async (permit: SendPermit) =>
      h
        .expect(await p.parts.deliver(p.thread, text, permit).catch((error: unknown) => error))
        .toBeInstanceOf(NotSentError);
    await refused(undefined as unknown as SendPermit);
    await refused({} as SendPermit);
    await refused(permitFor(id, 'Another text.'));
    await refused(permitFor(`${id}-other`, text));
    await refused(permitFor(id, text, ['someone@example.com']));
    h.expect(p.delivered().length).toBe(before);
    const permit = permitFor(id, text);
    await p.parts.deliver(p.thread, text, permit);
    await refused(permit);
    h.expect(p.delivered().length).toBe(before + 1);
  });

  h.it(MESSAGE_CASES.edits, async () => {
    const p = await platform();
    if (p.edit === undefined && p.delete === undefined) return;
    const l = listening(p.parts);
    const ref = await p.person('A message I will change.');
    const other = await p.person('A message I will remove.');
    await l.until(2);
    if (ref !== undefined) await p.edit?.(ref, 'The changed message.');
    if (other !== undefined) await p.delete?.(other);
    await ticks();
    const changes = l.events.filter((e) => e.type === 'edited' || e.type === 'deleted');
    h.expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      h.expect(Object.keys(change).sort()).toEqual(CHANGE_KEYS);
      h.expect(typeof change.messageRef).toBe('string');
    }
    l.stop.abort();
    await l.done;
  });

  h.it(MESSAGE_CASES.progress, async () => {
    const p = await platform();
    const declared = p.parts.traits.features.includes('progress');
    h.expect(typeof p.parts.progress === 'function').toBe(declared);
    if (p.parts.progress !== undefined) {
      await p.parts.progress(p.thread, true);
      await p.parts.progress(p.thread, false);
      h.expect(p.delivered()).toEqual([]);
    }
  });

  h.it(MESSAGE_CASES.dispose, async () => {
    const p = await platform();
    const l = listening(p.parts);
    await p.person('Before the end.');
    await l.until(1);
    let stopped = false;
    void l.done.then(() => (stopped = true));
    await p.parts.dispose();
    await ticks();
    h.expect(stopped).toBe(true);
    await p.person('After the end.').catch(() => undefined);
    await ticks();
    h.expect(l.events.length).toBe(1);
    await p.parts.dispose();
  });
});
