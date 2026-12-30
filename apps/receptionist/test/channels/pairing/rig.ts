// One receptionist that answers a chat channel and a phone, for the contact link tests (channels plan
// 4.4): the real runtime behind both, the real pairing over its own file, the real operations on the
// CLI, the operator API and MCP. The model is a fake that counts its calls, the chat platform is
// scripted, each key press of a call is a turn of its own as the carrier sends them, and the clock is
// moved by hand. Invented accounts and the fictional number range only.
import { type ContactRef, firstNumberLimits } from '@cardea/conversation';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { runTextChannel } from '../../../src/channels/text/index.js';
import { type ScriptedTextOptions, scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import { storedSettings } from '../../../src/cli/services.js';
import { deriveContactId } from '../../../src/contracts/contact.js';
import type { ConversationHost } from '../../../src/contracts/index.js';
import { createLiveSide } from '../../../src/core/live-side.js';
import { createPairingSide } from '../../../src/core/pairing-side.js';
import { openReceptionistRuntime } from '../../../src/core/receptionist-runtime.js';
import { createEventBus } from '../../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../../src/events/journal.js';
import type { ConversationEvent } from '../../../src/events/types.js';
import { contactIdFor } from '../../../src/knowledge/contact-id.js';
import { type ContactLink, listContactLinks } from '../../../src/knowledge/contact-links.js';
import { CONTACT_LINK_ACTION } from '../../../src/log/audit.js';
import { channelRecord } from '../../../src/outgoing/channel.js';
import { createGate, gateOf } from '../../../src/outgoing/gate.js';
import { readSettings } from '../../../src/settings/service.js';
import { openReceptionistFile, readReceptionistFile } from '../../../src/store/receptionist-store.js';
import type { Store } from '../../../src/store/sqlite.js';
import { baseInput } from '../../screening/fixtures.js';
import { onCleanup, slug } from '../../store/fixtures.js';
import { fakeTime, settled, watchedModel } from '../../support/takeover-rig.js';
import { CHAT, channelsHome } from '../harness.js';

export const SLUG = slug('studio');
/** The caller's phone, in the fictional range. */
export const PHONE = '+12025550147';
/** An invented account on the scripted chat platform. */
export const ACCOUNT = 'T0EXAMPLE:U0RILEY';
/** What the model answers: no two alike, so the loop check has nothing to act on. */
export const MODEL_LINE = /^(\w+) it is, thank you\.$/;
const WORDS =
  'amber birch cedar dune ember fjord grove heath inlet jade knoll lagoon maple north oak pine quartz reef slate tide'
    .split(' ')
    .map((word) => `${word[0]?.toUpperCase()}${word.slice(1)}`);
export const PHONE_CHANNEL = 'channel.phone-twilio';

/** How the scripted platform's accounts are named in a command. */
export const CHAT_IDENTITY = {
  kind: 'scripted' as const,
  normalise: (id: string) => id.replace(/\s+/g, '').toUpperCase(),
};

const PERSON: ScriptedTextOptions = { assurance: 'carrier_attested', selfPairing: true };

export async function pairingRig({ on = true }: { on?: boolean } = {}) {
  const h = await channelsHome([{ id: CHAT, opts: { identity: CHAT_IDENTITY } }]);
  onCleanup(() => h.close());
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });

  const set = async (key: string, value: string): Promise<void> => {
    const result = await h.run(['settings', 'set', 'studio', key, value], h.person);
    if (result.err !== '') throw new Error(result.err);
  };
  await set('recording.audio_default', 'false');
  if (on) await set('identity.self_pairing', 'true');

  const time = fakeTime();
  const notices: string[] = [];
  const errors: string[] = [];
  const warn = (error: unknown, message: string) => void errors.push(`${message}: ${String(error)}`);
  const sideOf = () =>
    createPairingSide({
      home: h.home,
      clock: time.clock,
      enabled: async (name) =>
        (await readReceptionistFile(h.home, name, readSettings)).document.identity?.self_pairing === true,
      notify: async (_slug, text) => void notices.push(text),
      warn: (_slug, error, message) => warn(error, message),
    });
  const side = sideOf();
  const pairing = side(SLUG);

  const bus = createEventBus({ clock: time.clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: time.clock });
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => events.push(event));
  const live = createLiveSide({ bus, journal, pairing: side });
  let answered = 0;
  const model = watchedModel(() => ({ say: `${WORDS[answered++ % WORDS.length]} it is, thank you.`, action: null }));
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());

  const runtimeOn = async (path: 'chat' | 'phone') => {
    const runtime = await openReceptionistRuntime({
      home: h.home,
      slug: SLUG,
      runtime: opened,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path:
        path === 'chat'
          ? { channelId: CHAT, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false }
          : { channelId: PHONE_CHANNEL, runtimeId: 'test', runtimeAudioRecording: false },
      limits: path === 'chat' ? { ...firstNumberLimits, maxSilenceMs: 3_600_000 } : firstNumberLimits,
      clock: time.clock,
      llm: model,
      live,
      ...(path === 'phone' ? { pairing: pairing.phone } : {}),
      warn,
    });
    onCleanup(() => runtime.close());
    return runtime;
  };
  const chatRuntime = await runtimeOn('chat');
  const phoneRuntime = await runtimeOn('phone');
  const { salt } = chatRuntime;

  /** Every session begun, as its channel named the other party. */
  const begun: (ContactRef & { on: string })[] = [];
  const noting = (on: string, host: ConversationHost): ConversationHost => ({
    begin(init) {
      begun.push({ ...init.contact, on });
      return host.begin(init);
    },
  });

  let threads = 0;

  return {
    h,
    home: h.home,
    time,
    model,
    events,
    notices,
    errors,
    begun,
    pairing,
    salt,
    set,
    memory: () => opened.memory(SLUG),
    phoneId: (number = PHONE) => contactIdFor(salt, 'phone', number),
    chatId: (account = ACCOUNT) => deriveContactId(salt, 'scripted', account),
    read: <T>(fn: (db: Store) => Promise<T>): Promise<T> => readReceptionistFile(h.home, SLUG, fn),
    async change<T>(fn: (db: Store) => Promise<T>): Promise<T> {
      const { store, close } = await openReceptionistFile(h.home, SLUG);
      try {
        return await store.transaction(fn);
      } finally {
        await close();
      }
    },
    links: (): Promise<ContactLink[]> => readReceptionistFile(h.home, SLUG, listContactLinks),
    codes: () =>
      readReceptionistFile(h.home, SLUG, (db) => db.all<Record<string, unknown>>('select * from pairing_codes')),
    audit: () =>
      readReceptionistFile(h.home, SLUG, (db) =>
        db.all<Record<string, unknown>>('select * from audit_log where kind = ? order by rowid', [CONTACT_LINK_ACTION]),
      ),
    transcript: () =>
      readReceptionistFile(h.home, SLUG, (db) =>
        db.all<{ role: string; text: string }>('select role, text from call_turns order by rowid'),
      ),

    /** Connects the chat platform. By default its accounts are people's, attested by the platform. */
    async chat(adapter: ScriptedTextOptions = PERSON) {
      const { parts, platform } = scriptedTextChannel(adapter);
      const file = await openReceptionistFile(h.home, SLUG);
      onCleanup(() => file.close());
      const channel = runTextChannel(parts, {
        salt,
        audience: () => 'guests',
        clock: time.clock,
        timers: time.timers,
        resolveContact: pairing.resolveContact,
        pairing: pairing.text,
        record: channelRecord(file.store, salt, CHAT),
        gate: gateOf(createGate(file.store, { salt, now: () => time.clock.now(), wait: async () => {} }), CHAT),
        onError: (error) => warn(error, 'the chat channel'),
      });
      const running = new AbortController();
      const run = channel.run(noting('chat', chatRuntime.host), running.signal);
      onCleanup(async () => {
        running.abort();
        await run;
        await channel.dispose();
      });
      await settled();
      return {
        /** A person writes; what they are answered. */
        async write(text: string, from = ACCOUNT): Promise<string[]> {
          const before = platform.delivered.length;
          await platform.post({ thread: `dm-${from}`, from, text });
          await channel.settled();
          await settled();
          await channel.settled();
          return platform.delivered.slice(before).map((d) => d.text);
        },
        delivered: () => platform.delivered.map((d) => d.text),
        /** The thread has been quiet so long that its session ends and is recorded. */
        async idle() {
          time.elapse(31 * 60_000);
          await channel.settled();
          await settled();
          await channel.settled();
        },
      };
    },

    /** Somebody calls. `claimed` is a caller id the carrier does not confirm. */
    async call(number = PHONE, assurance: ContactRef['assurance'] = 'carrier_attested') {
      const contact = { contactId: await pairing.resolveContact(contactIdFor(salt, 'phone', number)), assurance };
      const conversation = await noting('phone', phoneRuntime.host).begin({
        channelSessionRef: `call-${++threads}`,
        contact,
      });
      const turn = async (parts: unknown[], modality: string): Promise<string> => {
        let said = '';
        const heard = { sessionId: conversation.sessionId, contact, modality, parts };
        for await (const event of conversation.handler(heard as never, conversation.signal)) {
          if (event.type !== 'reply') continue;
          said += event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
        }
        return said;
      };
      return {
        sessionId: conversation.sessionId,
        say: (text: string) => turn([{ type: 'text', text, origin: 'party' }], 'text'),
        /** Keys each character, one turn each; what the last one was answered with. */
        async key(keys: string): Promise<string> {
          let said = '';
          for (const digits of keys) said = await turn([{ type: 'dtmf', digits, origin: 'party' }], 'dtmf');
          return said;
        },
        hangUp: () => conversation.finish({ by: 'caller_hung_up' }),
      };
    },

    /** A person writes `link`; the code they are sent. */
    async codeFor(chat: { write(text: string, from?: string): Promise<string[]> }, from?: string): Promise<string> {
      const [line] = await chat.write('link', from);
      const code = /\b\d{6}\b/.exec(line ?? '')?.[0];
      if (code === undefined) throw new Error(`no code in: ${line}`);
      return code;
    },

    /** The whole way: `link`, the call, the code, the question and 1. */
    async pair(chat: { write(text: string, from?: string): Promise<string[]> }, from?: string, number?: string) {
      const code = await this.codeFor(chat, from);
      const call = await this.call(number);
      const asked = await call.key(`*${code}`);
      if (asked !== PAIRING_CALL_LINES.question) throw new Error(`not asked: ${asked}`);
      time.elapse(5_000);
      const said = await call.key('1');
      await call.hangUp();
      return said;
    },
  };
}

export type PairingRig = Awaited<ReturnType<typeof pairingRig>>;

/** Six digits that are not `code`. */
export const otherThan = (code: string, n = 1): string => String((Number(code) + n) % 1_000_000).padStart(6, '0');
