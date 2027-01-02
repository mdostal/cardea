// The demo's operations client (PANT-3399): the real screens, with no install behind them. The setup
// wizard replays `wizard.next` as the current build answered it along a scripted path
// (`wizard-script.json`, checked against the build by `apps/receptionist/test/demo`), so the steps,
// help and review are the real ones. The visitor’s assistant, business and short names replace the
// examples in each reply. Other choices follow the scripted path.
// The rest is example data and scripted replies. Nothing leaves the page: no key, no network.
import type { CallOptions, CallResult, OperationsClient } from '../api/client';
import { OperationError } from '../api/client';
import type { StreamEvent } from '../api/events';
import type {
  MessageRecord,
  OperationInput,
  OperationName,
  OperationOutput,
  ReceptionistSummary,
  TrySound,
  Untrusted,
  UntrustedText,
  WizardAnswers,
  WizardNext,
} from '../api/operations';
import type { PersonClient, PhoneLine } from '../api/person';
import { ANSWERING } from '../app/connections';
import { personalBrand } from '../app/whom';
import { demoConversations, demoPeople, demoSearch } from './conversations';
import { EXAMPLE_BRAND, EXAMPLE_SLUG, exampleAnswer, exampleCalls, NEEDS_INSTALL } from './examples';
import { demoInsights } from './insights';
import recorded from './wizard-script.json';

interface RecordedTurn {
  answers: WizardAnswers;
  reply: unknown;
}

export interface WizardScript {
  scripted: WizardAnswers;
  turns: readonly RecordedTurn[];
}

const SCRIPT = recorded as unknown as WizardScript;

/** The answers whose typed value stands in for the scripted one in the replies. */
const TYPED_KEYS = ['assistant.1.name', 'brand', 'slug'] as const;

/** A short name made from a name, as the wizard suggests one: lowercase words joined by "-". */
export function shortNameOf(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const scriptedText = (script: WizardScript, key: string) => {
  const last = script.turns.at(-1)?.answers[key];
  return typeof last === 'string' ? last : '';
};

/** Every scripted value the visitor typed something else for, longest first, with what they typed. */
function swaps(script: WizardScript, answers: WizardAnswers): [string, string][] {
  const typed = (key: string) => {
    const value = answers[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const brand = typed('brand');
  const pairs: [string, string][] = [];
  for (const key of TYPED_KEYS) {
    const from = scriptedText(script, key);
    const to = key === 'slug' && typed('slug') === '' && brand !== '' ? shortNameOf(brand) : typed(key);
    if (from.length >= 3 && to !== '' && to !== from) pairs.push([from, to]);
  }
  return pairs.sort((a, b) => b[0].length - a[0].length);
}

function substitute<T>(value: T, pairs: readonly [string, string][]): T {
  if (pairs.length === 0) return structuredClone(value);
  return JSON.parse(JSON.stringify(value), (_key, item: unknown) => {
    if (typeof item !== 'string') return item;
    let text = item;
    for (const [from, to] of pairs) text = text.split(from).join(to);
    return text;
  }) as T;
}

/** The fields each recorded step asked for, by name, from the reply that showed it. */
function fieldsOf(turn: RecordedTurn | undefined): Map<string, { kind: string; required?: boolean }> {
  const next = (turn?.reply as WizardNext | undefined)?.next;
  return new Map((next?.fields ?? []).map((field) => [field.name, field]));
}

/**
 * The recorded reply for these answers: the furthest turn every earlier step of which the visitor has
 * answered. A step counts as answered when one of its answers is given and no required text of it is empty;
 * the values themselves do not matter, the replay follows the scripted path.
 */
export function replayWizard(script: WizardScript, answers: WizardAnswers): WizardNext {
  const { turns } = script;
  let reached = 0;
  for (let index = 1; index < turns.length; index += 1) {
    const before = turns[index - 1];
    const turn = turns[index];
    if (before === undefined || turn === undefined) break;
    const fields = fieldsOf(before);
    const added = Object.keys(turn.answers).filter((key) => !(key in before.answers));
    const given = (key: string) => {
      const value = answers[key];
      if (value === undefined) return false;
      const field = fields.get(key);
      return !(field?.required === true && field.kind !== 'boolean' && value === '');
    };
    const blank = added.some((key) => {
      const field = fields.get(key);
      return field?.required === true && field.kind !== 'boolean' && answers[key] === '';
    });
    if (blank || !added.some(given)) break;
    reached = index;
  }
  const turn = turns[reached];
  if (turn === undefined) throw new OperationError('internal_error', 'The demo has no recorded setup.', 500);
  return substitute(turn.reply as WizardNext, swaps(script, answers));
}

const untrusted = (text: string, source: UntrustedText['source'] = 'assistant'): UntrustedText => ({
  text,
  source,
  truncated: false,
});

const SOUND: TrySound = { fillers: false, chattiness: 'normal' };

/** The try-it conversation's scripted replies, by what the visitor's line is about. */
function tryReplies(brand: string, line: string): string[] {
  const said = line.toLowerCase();
  if (/\b(price|cost|quote|rate|budget)\b/.test(said))
    return ['I cannot quote prices myself, but I can take your details so someone gets back to you with a quote.'];
  if (/\b(book|meeting|appointment|call back|callback|time)\b/.test(said))
    return ['I can take a message with a good time to reach you. What name and number should I pass on?'];
  if (/\b(speak|talk|put me through|owner|person)\b/.test(said))
    return [`They are not free right now. I can take a message, and someone from ${brand} will call you back.`];
  if (/\b(bye|thanks|thank you)\b/.test(said)) return ['Thank you for calling. Goodbye!'];
  return [
    `Thanks, that sounds like something ${brand} would like to hear about.`,
    'Could I take your name and a number to call you back on?',
  ];
}

const minutesAgo = (now: () => number, minutes: number) => new Date(now() - minutes * 60_000).toISOString();

function exampleMessages(
  now: () => number,
  read: ReadonlySet<string>,
): { messages: MessageRecord[]; untrusted: Untrusted } {
  const rows = [
    {
      id: 'demo-message-1',
      call_id: 'demo-call-1',
      minutes: 39,
      caller_name: 'Sam Example',
      callback_number: '+1 303 555 0100',
      reason: 'A new website for a bakery',
      summary: 'Wants a quote for a new website and logo; free after 3 pm on weekdays.',
    },
    {
      id: 'demo-message-2',
      call_id: null,
      minutes: 2900,
      caller_name: 'Alex Placeholder',
      callback_number: '+1 303 555 0199',
      reason: 'Invoice question',
      summary: 'Asked whether last month’s invoice can be split into two payments.',
    },
  ];
  const text: Untrusted = {};
  const messages = rows.map((row, index) => {
    for (const key of ['caller_name', 'callback_number', 'reason', 'summary'] as const)
      text[`messages[${index}].${key}`] = untrusted(row[key], key === 'summary' ? 'summary' : 'party');
    return {
      id: row.id,
      call_id: row.call_id,
      created_at: minutesAgo(now, row.minutes),
      read: read.has(row.id),
      read_at: read.has(row.id) ? minutesAgo(now, 1) : null,
    };
  });
  return { messages, untrusted: text };
}

export interface DemoClientOptions {
  script?: WizardScript;
  now?: () => number;
  /** How long each answer takes, so the screens show their waiting states as they would. */
  delayMs?: number;
}

export interface DemoClient extends OperationsClient {
  /** Whether the visitor chose something the scripted path does not take (the banner says so). */
  offScript(): boolean;
  subscribe(listener: () => void): () => void;
  /** The scripted talk's events (PANT-3518): what was said so far, then each new line, as the live stream sends them. */
  stream(options: { session?: string; onEvent(event: StreamEvent): void }): { close(): void };
}

export function createDemoClient(options: DemoClientOptions = {}): DemoClient {
  const script = options.script ?? SCRIPT;
  const now = options.now ?? Date.now;
  const delayMs = options.delayMs ?? 0;
  // The demo opens on an example business already set up (PANT-3734); the setup adds the visitor's own.
  const receptionists: ReceptionistSummary[] = [{ slug: EXAMPLE_SLUG, level: 'screening' }];
  const brands = new Map<string, string>([[EXAMPLE_SLUG, EXAMPLE_BRAND]]);
  /** What the visitor called one here (PANT-3519). */
  const names = new Map<string, string>();
  const readMessages = new Set<string>();
  const listeners = new Set<() => void>();
  let off = false;
  let tries = 0;
  const tryBrand = new Map<string, string>();
  // The scripted talk on a call card: each session's events so far and who is listening to them.
  const talks = new Map<string, { events: StreamEvent[]; listeners: Set<(event: StreamEvent) => void> }>();
  let seq = 0;
  const emit = (sessionId: string, type: string, data: Record<string, unknown>, text?: UntrustedText) => {
    const talk = talks.get(sessionId);
    if (!talk) return;
    const event: StreamEvent = {
      seq: ++seq,
      type,
      sessionId,
      at: new Date(now()).toISOString(),
      data,
      untrusted: text ? { text } : {},
    };
    talk.events.push(event);
    for (const listener of talk.listeners) listener(event);
  };

  /** Each choice and yes/no answer of the scripted path: the visitor choosing otherwise is off the script. */
  const decisions = new Map<string, string | boolean>();
  const final = script.turns.at(-1)?.answers ?? {};
  for (const turn of script.turns)
    for (const field of (turn.reply as WizardNext).next?.fields ?? [])
      if ((field.kind === 'choice' || field.kind === 'boolean') && final[field.name] !== undefined)
        decisions.set(field.name, final[field.name] as string | boolean);

  const noteChoices = (answers: WizardAnswers) => {
    if (off) return;
    if (![...decisions].some(([key, value]) => answers[key] !== undefined && answers[key] !== value)) return;
    off = true;
    for (const listener of listeners) listener();
  };

  // biome-ignore lint/suspicious/noExplicitAny: one switch answers every operation; each branch returns its own output.
  const answer = (name: OperationName, input: any): { data: unknown; untrusted?: Untrusted } => {
    switch (name) {
      case 'wizard.next': {
        const answers = (input.answers ?? {}) as WizardAnswers;
        noteChoices(answers);
        return { data: replayWizard(script, answers) };
      }
      case 'receptionist.add': {
        const slug = String(input.slug || EXAMPLE_SLUG);
        if (!receptionists.some((row) => row.slug === slug)) receptionists.push({ slug, level: 'screening' });
        brands.set(slug, String(input.brand || EXAMPLE_BRAND));
        return { data: { slug, recovered: false, next: 'cardea receptionist list' } };
      }
      case 'settings.wizard':
        return { data: { receptionist: input.slug, next: `cardea settings show ${input.slug}` } };
      case 'receptionist.list':
        return {
          data: { receptionists: receptionists.map((one) => ({ ...one, named: names.has(one.slug) })) },
          untrusted: Object.fromEntries(
            receptionists.flatMap(({ slug }, index) => [
              [`receptionists[${index}].brand`, untrusted(brands.get(slug) ?? EXAMPLE_BRAND, 'operator')],
              [`receptionists[${index}].name`, untrusted(names.get(slug) ?? 'Front desk', 'operator')],
            ]),
          ),
        };
      case 'receptionist.answers_for': {
        const brand = input.personal ? personalBrand(input.name) : String(input.name);
        brands.set(input.slug, brand);
        return {
          data: { receptionist: input.slug, personal: input.personal === true, changed: [input.slug] },
          untrusted: { answers_for: untrusted(brand, 'operator') },
        };
      }
      case 'receptionist.rename':
        if (input.name) names.set(input.slug, String(input.name));
        else names.delete(input.slug);
        return { data: { slug: input.slug, named: names.has(input.slug) } };
      case 'calls.list':
        if (receptionists.length === 0) return { data: { calls: [] } };
        {
          const { calls, untrusted: words } = exampleCalls(now);
          return { data: { calls }, untrusted: words };
        }
      case 'conversations.list':
        return demoConversations(now, input);
      case 'conversations.search':
        return demoSearch(now, input);
      case 'conversations.people':
        return demoPeople(now, input);
      case 'insights.show':
        return {
          data: demoInsights(
            now,
            input,
            receptionists.map(({ slug }) => slug),
          ),
        };
      case 'conversations.find': {
        const held = exampleCalls(now).calls.some((call) => call.id === input.id);
        return {
          data: { held_by: held ? [{ receptionist: EXAMPLE_SLUG, kind: 'conversation' }] : [], not_read: [] },
        };
      }
      case 'messages.list': {
        if (receptionists.length === 0) return { data: { messages: [] } };
        const all = exampleMessages(now, readMessages);
        const messages = input.unread ? all.messages.filter((row) => !row.read) : all.messages;
        return { data: { messages }, untrusted: input.unread ? {} : all.untrusted };
      }
      case 'try.start': {
        tries += 1;
        const sessionId = `demo-try-${tries}`;
        const brand = brands.get(input.slug) ?? EXAMPLE_BRAND;
        tryBrand.set(sessionId, brand);
        return {
          data: {
            session_id: sessionId,
            opening_line: null,
            suggested_line: 'Hi, I would like to talk about a new project.',
            sound: SOUND,
          },
          untrusted: { opening_line: untrusted(`Hello, ${brand}, how can I help?`) },
        };
      }
      case 'try.say': {
        const brand = tryBrand.get(input.session_id) ?? EXAMPLE_BRAND;
        const replies = tryReplies(brand, String(input.text ?? ''));
        const ended = replies.at(-1)?.endsWith('Goodbye!') ?? false;
        return {
          data: { session_id: input.session_id, replies: [], tuned: null, refused: null, ended, sound: SOUND },
          untrusted: Object.fromEntries(replies.map((text, index) => [`replies[${index}]`, untrusted(text)])),
        };
      }
      case 'try.end':
        return { data: { session_id: input.session_id, to_keep: [] } };
      // The call card (PANT-3518): voice needs Cardea installed, so the demo talks by typing only.
      case 'settings.show':
        return {
          data: {
            receptionist: input.slug,
            revision: 1,
            adapters: [{ capability: 'booking', adapter: 'calcom', settings: '', adapter_label: 'Cal.com' }],
            settings: [
              { setting: ANSWERING, value: true },
              {
                setting: 'calls.opening_line',
                value: `Hello, ${brands.get(input.slug) ?? EXAMPLE_BRAND}, how can I help?`,
              },
            ],
          },
        };
      case 'talk.voice':
        return { data: { configured: false } };
      case 'knowledge.add':
        return { data: { entry: { id: 'demo-knowledge', public: true }, answering: true } };
      case 'talk.start': {
        tries += 1;
        const sessionId = `demo-talk-${tries}`;
        const brand = brands.get(input.slug) ?? EXAMPLE_BRAND;
        tryBrand.set(sessionId, brand);
        talks.set(sessionId, { events: [], listeners: new Set() });
        emit(sessionId, 'session.started', { controls: [] });
        emit(sessionId, 'reply.spoken', {}, untrusted(`Hello, ${brand}, how can I help?`));
        return { data: { session_id: sessionId } };
      }
      case 'talk.say': {
        const sessionId = String(input.session_id);
        const text = String(input.text ?? '');
        emit(sessionId, 'turn.heard', {}, untrusted(text, 'party'));
        const replies = tryReplies(tryBrand.get(sessionId) ?? EXAMPLE_BRAND, text);
        for (const reply of replies) emit(sessionId, 'reply.spoken', {}, untrusted(reply));
        const ended = replies.at(-1)?.endsWith('Goodbye!') ?? false;
        if (ended) emit(sessionId, 'session.ended', { outcome: 'ended' });
        return { data: { session_id: sessionId, outcome: ended ? { kind: 'ended', why: 'goodbye' } : null } };
      }
      case 'talk.end':
        emit(String(input.session_id), 'session.ended', { outcome: 'ended' });
        return { data: { session_id: input.session_id, outcome: { kind: 'ended', why: 'ended_by_operator' } } };
      default: {
        const example = exampleAnswer(name, input, { now, brand: (slug) => brands.get(slug) ?? EXAMPLE_BRAND });
        if (example) return example;
        throw new OperationError('unsupported_surface', NEEDS_INSTALL, 400);
      }
    }
  };

  const client: DemoClient = {
    offScript: () => off,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stream({ session, onEvent }) {
      const talk = session === undefined ? undefined : talks.get(session);
      if (!talk) return { close() {} };
      for (const event of talk.events) onEvent(event);
      talk.listeners.add(onEvent);
      return {
        close() {
          talk.listeners.delete(onEvent);
        },
      };
    },
    async characterImage() {
      throw new OperationError('unsupported_surface', 'Not in the demo.', 400);
    },
    async characterModel() {
      throw new OperationError('no_model', 'The demo faces have no 3D model.', 404);
    },
    async recording() {
      throw new OperationError('no_audio', 'The demo calls have no recordings.', 404);
    },
    async liveCamera() {
      return null;
    },
    async liveRoom() {
      return null;
    },
    async liveVoice() {
      return null;
    },
    async call<N extends OperationName>(
      name: N,
      input: OperationInput<N>,
      callOptions: CallOptions = {},
    ): Promise<CallResult<OperationOutput<N>>> {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (callOptions.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const result = answer(name, input);
      return { kind: 'done', data: result.data as OperationOutput<N>, untrusted: result.untrusted ?? {} };
    },
  };
  return client;
}

const EXAMPLE_LINE: PhoneLine = {
  inside: false,
  company: 'Example phone company',
  connected: true,
  unfinished: false,
  number: '+13035550142',
  ready: true,
  restart_needed: false,
  can_restart: false,
  problem: null,
  companies: [],
};

/** The demo approves nothing and takes no key: a visitor's key must never be typed here. */
export function createDemoPerson(): PersonClient {
  const refuse = async (): Promise<never> => {
    throw new OperationError('unsupported_surface', NEEDS_INSTALL, 0);
  };
  return {
    addDevice: refuse,
    approvePanel: refuse,
    installs: async () => ({ shown: false }),
    addOrganisation: refuse,
    checkInstalls: async () => ({}),
    forgetInstall: refuse,
    look: refuse,
    approve: refuse,
    refuse,
    approveAll: refuse,
    askAgain: refuse,
    providers: refuse,
    giveModel: refuse,
    startFlayrLink: refuse,
    flayrLinkState: refuse,
    giveFlayrKey: refuse,
    google: refuse,
    giveGoogleClient: refuse,
    connectGoogle: refuse,
    removeGoogle: refuse,
    askMeetRight: refuse,
    removeMeetTranscripts: refuse,
    adapterKeys: refuse,
    giveKeys: refuse,
    removeSetupHelper: refuse,
    setupFollowUp: async () => ({ available: false }),
    booking: refuse,
    tryBookingAccount: refuse,
    sameBookingAccount: refuse,
    bookingTimes: refuse,
    connectBooking: refuse,
    operatorPhone: refuse,
    // The example line, read only: Phone numbers shows it; changing it needs Cardea installed.
    phoneLine: async () => EXAMPLE_LINE,
    connectPhone: refuse,
    phoneNumbers: refuse,
    answerPhoneNumber: refuse,
    letPhoneNumberGo: refuse,
    lookUpNames: refuse,
    reconnectPhoneNumber: refuse,
    takePhoneNumber: refuse,
    buyPhoneNumber: refuse,
    restart: refuse,
  };
}
