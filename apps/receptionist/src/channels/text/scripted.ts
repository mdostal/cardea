// A scripted text adapter for tests (c4-channel-message-contract): the parts of the message contract
// over an in-memory platform. The platform holds threads where people, bots and the receptionist
// itself post; the adapter reports what people post, drops its own and automated messages, and
// keeps what it delivered. Its identity kind, assurance and `selfPairing` are options, so one test
// adapter stands in for a platform of either assurance.

import type { ChannelFeature } from '@cardea/conversation';
import type { ContactIdKind } from '../../contracts/contact.js';
import type { InboundEvent, InboundSink, MessageChannelParts, ThreadRef } from '../../contracts/index.js';
import type { SendPermit } from '../../contracts/outgoing.js';
import { handOver } from '../../outgoing/permit.js';

/** The receptionist's own account on the scripted platform. */
export const SCRIPTED_SELF_ID = 'U0SELF';

export interface ScriptedTextOptions {
  kind?: ContactIdKind;
  assurance?: 'claimed' | 'carrier_attested';
  selfPairing?: boolean;
  /** Features beyond `text`; default `threads`, `edits` and `progress`. */
  features?: readonly ChannelFeature[];
  maxTextLength?: number;
}

export interface PlatformPost {
  thread: string;
  /** A person's account id, `self` (the receptionist's own account) or `bot` (an automated poster). */
  from: string | 'self' | 'bot';
  displayName?: string;
  text: string;
  /** A direct conversation with the receptionist; default true. */
  direct?: boolean;
  mention?: boolean;
  attachments?: number;
}

export interface Delivered {
  threadId: string;
  text: string;
  messageRef: string;
}

/** The fake platform a test drives, and what the adapter did on it. */
export interface ScriptedPlatform {
  /** Posts a message; resolves with its reference once the runner took it (or at once when nobody listens). */
  post(post: PlatformPost): Promise<string>;
  /** Edits a posted message: the platform reports the edit, then the new text under the same reference. */
  edit(thread: string, messageRef: string, text: string, post?: Partial<PlatformPost>): Promise<void>;
  delete(thread: string, messageRef: string): Promise<void>;
  readonly delivered: readonly Delivered[];
  readonly progress: readonly { threadId: string; on: boolean }[];
  readonly notices: readonly string[];
  /** Whether the adapter currently reports to a sink. */
  listening(): boolean;
  /** Every event the adapter handed the sink, as it handed them. */
  readonly reported: readonly InboundEvent[];
}

export function scriptedTextChannel(opts: ScriptedTextOptions = {}): {
  parts: MessageChannelParts;
  platform: ScriptedPlatform;
} {
  const features = opts.features ?? ['threads', 'edits', 'progress'];
  const delivered: Delivered[] = [];
  const progress: { threadId: string; on: boolean }[] = [];
  const notices: string[] = [];
  const reported: InboundEvent[] = [];
  const posts = new Map<string, PlatformPost>();
  let sink: InboundSink | undefined;
  let nextRef = 0;
  let disposed = false;
  let stopListening = (): void => {};

  /** What a person's post becomes; own and automated posts become nothing. */
  function translate(post: PlatformPost, messageRef: string): InboundEvent | undefined {
    if (post.from === SCRIPTED_SELF_ID || post.from === 'self' || post.from === 'bot') return undefined;
    return {
      type: 'message',
      thread: { id: post.thread },
      author: { id: post.from, ...(post.displayName === undefined ? {} : { displayName: post.displayName }) },
      text: post.text,
      messageRef,
      direct: post.direct ?? true,
      ...(post.mention === undefined ? {} : { mention: post.mention }),
      attachments: post.attachments ?? 0,
    };
  }

  async function report(event: InboundEvent | undefined) {
    if (event === undefined || sink === undefined) return;
    reported.push(event);
    await sink(event);
  }

  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', ...features] },
    identity: {
      kind: opts.kind ?? 'scripted',
      assurance: opts.assurance ?? 'claimed',
      selfPairing: opts.selfPairing ?? false,
    },
    limits: { maxTextLength: opts.maxTextLength ?? 4000 },

    listen(given, signal) {
      if (disposed || signal.aborted) return Promise.resolve();
      sink = given;
      return new Promise<void>((resolve) => {
        stopListening = () => {
          sink = undefined;
          signal.removeEventListener('abort', stopListening);
          resolve();
        };
        signal.addEventListener('abort', stopListening, { once: true });
      });
    },

    async deliver(to: ThreadRef, text: string, permit: SendPermit) {
      if (disposed) throw new Error('the scripted adapter is disposed');
      await handOver(permit, { thread: to.id, text });
      const messageRef = `m${++nextRef}`;
      delivered.push({ threadId: to.id, text, messageRef });
      posts.set(messageRef, { thread: to.id, from: 'self', text });
      return { messageRef };
    },

    ...(features.includes('progress')
      ? {
          async progress(to: ThreadRef, on: boolean) {
            progress.push({ threadId: to.id, on });
          },
        }
      : {}),

    async notify(notice) {
      notices.push(notice.text);
    },

    async dispose() {
      disposed = true;
      stopListening();
    },
  };

  const platform: ScriptedPlatform = {
    async post(post) {
      const messageRef = `m${++nextRef}`;
      posts.set(messageRef, post);
      await report(translate(post, messageRef));
      return messageRef;
    },
    async edit(thread, messageRef, text, more = {}) {
      const before = posts.get(messageRef);
      if (before === undefined) throw new Error(`no message ${messageRef}`);
      const after = { ...before, ...more, thread, text };
      posts.set(messageRef, after);
      if (translate(after, messageRef) === undefined) return;
      await report({ type: 'edited', thread: { id: thread }, messageRef });
      await report(translate(after, messageRef));
    },
    async delete(thread, messageRef) {
      const before = posts.get(messageRef);
      posts.delete(messageRef);
      if (before === undefined || translate(before, messageRef) === undefined) return;
      await report({ type: 'deleted', thread: { id: thread }, messageRef });
    },
    delivered,
    progress,
    notices,
    reported,
    listening: () => sink !== undefined,
  };

  return { parts, platform };
}
