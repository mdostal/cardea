// Shared-memory test rig (c4-shared-memory-voice-text, plan section 4.5):
// one or more real receptionists backed by `memory.builtin`, real `contact_links`,
// `openReceptionistRuntime`, the scripted text adapter and a scripted live phone
// path. Uses placeholder names, invented ids and the fictional number range only.
import {
  type ContactRef,
  firstNumberLimits,
  type LlmRequest,
  type MemoryCapability,
  type TurnDecision,
} from '@cardea/conversation';
import type { CardChange } from '../../../src/calls/card.js';
import { runTextChannel } from '../../../src/channels/text/index.js';
import { type ScriptedTextOptions, scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import { storedSettings } from '../../../src/cli/services.js';
import type { PhoneEnds } from '../../../src/contracts/caller-number.js';
import { deriveContactId } from '../../../src/contracts/contact.js';
import type { ConversationHost } from '../../../src/contracts/index.js';
import { createLiveSide } from '../../../src/core/live-side.js';
import { createPairingSide } from '../../../src/core/pairing-side.js';
import { openReceptionistRuntime } from '../../../src/core/receptionist-runtime.js';
import { createEventBus } from '../../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../../src/events/journal.js';
import { contactIdFor } from '../../../src/knowledge/contact-id.js';
import { linkContact, unlinkContact } from '../../../src/knowledge/contact-links.js';
import { readSettings } from '../../../src/settings/service.js';
import { openReceptionistFile, readReceptionistFile } from '../../../src/store/receptionist-store.js';
import type { Slug } from '../../../src/store/slug.js';
import type { Store } from '../../../src/store/sqlite.js';
import { baseInput } from '../../screening/fixtures.js';
import { onCleanup, slug } from '../../store/fixtures.js';
import { openGate } from '../../support/permits.js';
import { fakeTime, settled, watchedModel } from '../../support/takeover-rig.js';
import { CHAT, channelsHome } from '../harness.js';

export const PHONE = '+12025550147';
export const ACCOUNT = 'T0EXAMPLE:U0RILEY';
export const PHONE_CHANNEL = 'channel.phone-twilio';

const CHAT_IDENTITY = {
  kind: 'scripted' as const,
  normalise: (id: string) => id.replace(/\s+/g, '').toUpperCase(),
};

const WORDS =
  'amber birch cedar dune ember fjord grove heath inlet jade knoll lagoon maple north oak pine quartz reef slate tide'
    .split(' ')
    .map((word) => `${word[0]?.toUpperCase()}${word.slice(1)}`);

/** Every `origin: "memory"` text part sent to the model in a request. */
export function memoryTexts(req: LlmRequest<TurnDecision> | undefined): string[] {
  if (req === undefined) throw new Error('expected a model request');
  const out: string[] = [];
  for (const part of req.input.context) {
    if (part.type === 'text' && part.origin === 'memory') out.push(part.text);
  }
  return out;
}

export async function sharedMemoryRig(
  names: readonly string[] = ['studio'],
  /** Changes the memory the conversations get, for a test that makes it slow or fail. */
  memoryAs: (memory: MemoryCapability) => MemoryCapability = (memory) => memory,
) {
  const h = await channelsHome([{ id: CHAT, opts: { identity: CHAT_IDENTITY } }]);
  onCleanup(() => h.close());

  const slugs: Record<string, Slug> = {};
  const { operatorSegments: _segments, ...screening } = baseInput();

  for (const name of names) {
    if (name !== 'studio') {
      const created = await h.run(
        ['receptionist', 'add', name, '--brand', name, '--blurb', `${name} studio`, '--no-record-audio'],
        h.person,
      );
      if (created.err !== '') throw new Error(created.err);
    }
    slugs[name] = slug(name);
    await h.storeRuleBlock(name, 'screening', { version: 1, ...screening });
    const set = await h.run(['settings', 'set', name, 'recording.audio_default', 'false'], h.person);
    if (set.err !== '') throw new Error(set.err);
  }

  const time = fakeTime();
  const errors: string[] = [];
  const warn = (error: unknown, message: string) =>
    void errors.push(`${message}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);

  const side = createPairingSide({
    home: h.home,
    clock: time.clock,
    enabled: async (name) =>
      (await readReceptionistFile(h.home, name, readSettings)).document.identity?.self_pairing === true,
    notify: async () => {},
    warn: (_slug, error, message) => warn(error, message),
  });

  const bus = createEventBus({ clock: time.clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: time.clock });
  const live = createLiveSide({ bus, journal, pairing: side });

  /** What the next card update proposes. */
  const cards: { next: CardChange[] } = { next: [] };

  let answered = 0;
  const baseModel = watchedModel(() => ({
    say: `${WORDS[answered++ % WORDS.length]} noted, thank you.`,
    action: null,
  }));
  const model = {
    id: baseModel.id,
    get requests() {
      return baseModel.requests;
    },
    async generate<T>(req: LlmRequest<T>) {
      const partyText = req.input.context
        .filter((p) => p.type === 'text' && p.origin === 'party')
        .map((p) => (p.type === 'text' ? p.text : ''))
        .join(' ')
        .trim();
      // The card update after a call (M6-02). Most of these tests are about `last_call`, so the card stays empty.
      if (req.schema.safeParse({ changes: [] }).success) {
        return {
          value: { changes: cards.next.splice(0) } as T,
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop' as const,
          model: 'scripted',
        };
      }
      const summaryCandidate = { summary: partyText || 'Caller spoke with receptionist.' };
      if (req.schema.safeParse(summaryCandidate).success) {
        return {
          value: summaryCandidate as T,
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop' as const,
          model: 'scripted',
        };
      }
      return baseModel.generate(req);
    },
  };
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const runtime = { ...opened, memory: (name: string) => memoryAs(opened.memory(name)) };

  const runtimes = new Map<
    string,
    {
      chat: Awaited<ReturnType<typeof openReceptionistRuntime>>;
      phone: Awaited<ReturnType<typeof openReceptionistRuntime>>;
      pairing: ReturnType<typeof side>;
      salt: string;
    }
  >();

  const begun: (ContactRef & { on: string; receptionist: string; channelSessionRef: string })[] = [];

  for (const name of names) {
    const s = slugs[name] as Slug;
    const pairing = side(s);
    const chat = await openReceptionistRuntime({
      home: h.home,
      slug: s,
      runtime,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path: { channelId: CHAT, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
      limits: firstNumberLimits,
      clock: time.clock,
      llm: model,
      live,
      warn,
    });
    const phone = await openReceptionistRuntime({
      home: h.home,
      slug: s,
      runtime,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path: { channelId: PHONE_CHANNEL, runtimeId: 'test', runtimeAudioRecording: false },
      limits: firstNumberLimits,
      clock: time.clock,
      llm: model,
      live,
      warn,
    });
    onCleanup(async () => {
      await chat.close();
      await phone.close();
    });
    runtimes.set(name, { chat, phone, pairing, salt: chat.salt });
  }

  const getRuntime = (name = 'studio') => {
    const r = runtimes.get(name);
    if (!r) throw new Error(`unknown receptionist ${name}`);
    return r;
  };

  const noting = (receptionist: string, on: string, host: ConversationHost): ConversationHost => ({
    begin(init) {
      begun.push({ ...init.contact, on, receptionist, channelSessionRef: init.channelSessionRef });
      return host.begin(init);
    },
  });

  let callSeq = 0;

  return {
    h,
    home: h.home,
    slugs,
    time,
    model,
    bus,
    cards,
    errors,
    begun,
    memory: (name = 'studio') => opened.memory(slugs[name] as Slug),
    phoneId: (number = PHONE, name = 'studio') => contactIdFor(getRuntime(name).salt, 'phone', number),
    chatId: (account = ACCOUNT, name = 'studio') => deriveContactId(getRuntime(name).salt, 'scripted', account),
    read: <T>(fn: (db: Store) => Promise<T>, name = 'studio'): Promise<T> =>
      readReceptionistFile(h.home, slugs[name] as Slug, fn),
    async change<T>(fn: (db: Store) => Promise<T>, name = 'studio'): Promise<T> {
      const { store, close } = await openReceptionistFile(h.home, slugs[name] as Slug);
      try {
        return await store.transaction(fn);
      } finally {
        await close();
      }
    },

    async link(aliasId: string, contactId: string, name = 'studio') {
      const res = await this.change(
        (tx) =>
          linkContact(tx, {
            aliasId,
            contactId,
            aliasKind: 'scripted',
            linkedBy: 'operator',
            at: new Date(time.clock.now()).toISOString(),
          }),
        name,
      );
      if (!res.ok) throw new Error(`link failed: ${res.reason}`);
      return res.link;
    },

    async unlink(aliasId: string, name = 'studio') {
      return this.change((tx) => unlinkContact(tx, aliasId), name);
    },

    async chat(
      opts: {
        name?: string;
        adapter?: ScriptedTextOptions;
        resolveContact?: (aliasId: string) => string | Promise<string>;
      } = {},
    ) {
      const name = opts.name ?? 'studio';
      const rt = getRuntime(name);
      const { parts, platform } = scriptedTextChannel(opts.adapter ?? { assurance: 'carrier_attested' });
      const channel = runTextChannel(parts, {
        salt: rt.salt,
        audience: () => 'guests',
        clock: time.clock,
        timers: time.timers,
        resolveContact: opts.resolveContact ?? rt.pairing.resolveContact,
        gate: openGate,
        onError: (error) => warn(error, 'the chat channel'),
      });
      const running = new AbortController();
      const run = channel.run(noting(name, 'chat', rt.chat.host), running.signal);
      onCleanup(async () => {
        running.abort();
        await run;
        await channel.dispose();
      });
      await settled();
      return {
        platform,
        channel,
        async write(text: string, from = ACCOUNT, thread = `dm-${from}`): Promise<string[]> {
          const before = platform.delivered.length;
          await platform.post({ thread, from, text });
          await channel.settled();
          await settled();
          await channel.settled();
          return platform.delivered.slice(before).map((d) => d.text);
        },
        async idle() {
          time.elapse(31 * 60_000);
          await channel.settled();
          await settled();
          await channel.settled();
        },
      };
    },

    async call(
      opts: {
        name?: string;
        number?: string;
        assurance?: ContactRef['assurance'];
        channelSessionRef?: string;
        /** The name the phone company lists for the number (CNAM, PANT-3641), as the phone channel reads it. */
        listedName?: string;
        /** The two numbers of the call, as the phone channel hands them on (PANT-3747). */
        ends?: PhoneEnds;
        resolveContact?: (contactId: string) => string | Promise<string>;
      } = {},
    ) {
      const name = opts.name ?? 'studio';
      const number = opts.number ?? PHONE;
      const assurance = opts.assurance ?? 'carrier_attested';
      const rt = getRuntime(name);
      const rawId = contactIdFor(rt.salt, 'phone', number);
      const resolve = opts.resolveContact ?? rt.pairing.resolveContact;
      const contactId = await resolve(rawId);
      const contact: ContactRef = { contactId, assurance };
      const channelSessionRef = opts.channelSessionRef ?? `CA-call-${++callSeq}`;
      const conversation = await noting(name, 'phone', rt.phone.host).begin({
        channelSessionRef,
        contact,
        ...(opts.listedName === undefined ? {} : { listedName: opts.listedName }),
        ...(opts.ends === undefined ? {} : { ends: opts.ends }),
      });
      const say = async (text: string): Promise<string> => {
        let said = '';
        const heard = {
          sessionId: conversation.sessionId,
          contact,
          modality: 'text' as const,
          parts: [{ type: 'text' as const, text, origin: 'party' as const }],
        };
        for await (const event of conversation.handler(heard, conversation.signal)) {
          if (event.type !== 'reply') continue;
          said += event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
        }
        return said;
      };
      return {
        sessionId: conversation.sessionId,
        channelSessionRef,
        contact,
        say,
        hangUp: () => conversation.finish({ by: 'caller_hung_up' }),
      };
    },
  };
}
