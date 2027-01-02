// The wizard's own steps (R0.16): identity, type, review, apply and verify, and the receptionist
// types as setup sees them. Identity and type ask; review, apply and verify have nothing to answer and are
// carried out by the runner in that order once every other step is answered.
import type { Answers } from '@cardea/conversation';
import { BOOKING_CALENDLY_REQUIRED_SCOPES } from '../../adapters/booking/calendly/settings.js';
import { CALENDLY_REQUIRED_SCOPES } from '../../adapters/calendar/calendly/settings.js';
import {
  AUDIO_STAYS,
  AUDIO_TO_OPENAI,
  audioReceiver,
  LOCAL_SPEECH,
  onOwnNetwork,
  speechHost,
} from '../../adapters/voice-runtime/livekit/speech-server.js';
import { CAPABILITY_IDS } from '../../capabilities.js';
import { CHARACTER_CAPABILITY } from '../../contracts/character.js';
import { blurbField, brandField, slugField } from '../../operations/ops/fields.js';
import { isCarrierKey } from '../../phone/carrier-keys.js';
import { TYPE_PRESETS as SETTINGS_PRESETS } from '../../settings/presets.js';
import { TYPE_IDS } from '../../settings/schema.js';
import { monthlyCostLine } from '../costs.js';
import { optionWords, pickedOf } from '../options.js';
import type { AnswerValue, CapabilityAsk, CoreWizardStep, PlanField, PlanStep, StackRow, TypePreset } from '../plan.js';
import { suggestShortName } from '../short-name.js';
import { PHONE_BUY_KEY, PHONE_NUMBER_KEY } from './phone.js';
import { roleSlugProblem } from './roles.js';
import { STORAGE_ADAPTER_KEY } from './storage.js';
import { LOCAL_MODEL_ADAPTER, WHERE_MODELS_KEY, wantsRental } from './where.js';

export const IDENTITY_STEP_ID = 'identity';
export const TYPE_STEP_ID = 'type';
export const REVIEW_STEP_ID = 'review';
export const APPLY_STEP_ID = 'apply';
export const VERIFY_STEP_ID = 'verify';

export const SLUG_KEY = 'slug';

/**
 * What an answers document holds for a carrier key the person chose to give after setup (PANT-2743).
 * It is not a value: nothing is stored for the key, and the receptionist answers no phone calls until
 * the key is typed with `cardea settings wizard <slug> <capability>`. Only a field with `later` takes it.
 */
export const SECRET_LATER = '[later]';

/**
 * What an answers document holds for a `secret` field once its value is held elsewhere: typed at the
 * prompt, or read by the answers loader from a file. The value itself is never an answer.
 */
export const SECRET_PROVIDED = '[provided]';

/**
 * What the review of a Settings change shows for a key the person approving it types in the page (PANT-3412).
 * Only `wizard.next` puts it in the answers it reviews; no run ever stores or applies it.
 */
export const SECRET_AT_APPROVAL = '[at-approval]';

/**
 * True when the answers leave a carrier key for later: the phone path then waits for it. Another key
 * left for later (PANT-3163) does not hold up the phone.
 */
export function keysLeftForLater(answers: Answers, prefix = ''): boolean {
  return Object.entries(answers).some(
    ([key, value]) => value === SECRET_LATER && key.startsWith(prefix) && isCarrierKey(key),
  );
}

/** The command that gives a key left for later, at a terminal. */
export function laterCommand(slug: unknown, capability: string): string {
  // One key for the whole install: every role made in this run, and any made later, thinks with it.
  if (capability === LLM_CAPABILITY) return 'cardea setup model';
  const named = typeof slug === 'string' && slug !== '' ? slug : '<slug>';
  return `cardea settings wizard ${named} ${capability}`;
}
export const BRAND_KEY = 'brand';
export const BLURB_KEY = 'blurb';
export const TYPE_KEY = 'type';

export const CALENDAR_CAPABILITY = 'calendar';
export const CHANNEL_CAPABILITY = 'channel';
export const LLM_CAPABILITY = 'llm';
export const MEMORY_CAPABILITY = 'memory';
export const NUMBERS_CAPABILITY = 'numbers';
export const VOICE_RUNTIME_CAPABILITY = 'voice_runtime';

/**
 * Not asked while a receptionist is set up: only an adapter added later needs a voice of its own, and
 * the question would look as if phone calls did. A script may answer it, and `settings wizard` asks it.
 */
export const ASKED_LATER: readonly string[] = Object.freeze(['tts', CHARACTER_CAPABILITY]);

/** D75. One boolean per section also works as a dotted answers-file key. */
export const SETUP_CHOICES = [
  {
    id: 'model',
    title: 'The AI model',
    capability: LLM_CAPABILITY,
    // What a model is and what skipping costs (PANT-2746, f25, f32).
    help: [
      'The model is the AI your assistants think and talk with. Without one they cannot talk.',
      'Cardea itself runs on this computer either way; this is only about which AI it uses to think.',
      'The next page lists the models with what each typically costs.',
    ].join('\n'),
  },
  {
    id: 'phone',
    title: 'Phone',
    capability: NUMBERS_CAPABILITY,
    help: 'Get a phone number people can call, or talk by voice in your browser. You can do this later.',
  },
  {
    id: 'where',
    title: 'Where it runs',
    capability: MEMORY_CAPABILITY,
    help: [
      'Which computer Cardea runs on, and where it keeps what it remembers.',
      'Skip this and it runs on this computer and keeps its memory here.',
    ].join('\n'),
  },
  {
    id: 'integrations',
    title: 'Calendar and other tools',
    capability: CALENDAR_CAPABILITY,
    help: 'Connect your calendar, a booking service, email and other tools you use.',
  },
  {
    id: CHARACTER_CAPABILITY,
    title: 'Face',
    capability: CHARACTER_CAPABILITY,
    // What a character is and that it is optional (PANT-2702, f07: thirteen of thirty simulated personas
    // did not know why a phone receptionist would have one).
    help: 'A face gives it a picture for video meetings and a voice of its own. You make one in another tool and bring it in here. Most people skip this.',
  },
] as const;
export type SetupChoice = (typeof SETUP_CHOICES)[number]['id'];

/**
 * The sections a person skips by pressing Enter (PANT-3162, walkthrough #3). Setting one up preselects what it
 * recommends: a phone number, a model that needs a key. Suggested skipped, Enter through setup still gives a
 * receptionist reached at the terminal that needs no key (B6.6). A script that leaves the header out still
 * takes the default, "set up now", so the answers it gives for the section stand.
 */
export const SKIPPED_BY_DEFAULT: readonly SetupChoice[] = ['phone', 'where'];

/**
 * The header of a section. `phoneSetUp`: the answers set up a phone number, so "Where it runs" is suggested
 * set up, not skipped: a phone line needs Cardea to start by itself (PANT-3162).
 */
export function choiceHeader(
  choice: (typeof SETUP_CHOICES)[number],
  context: { phoneSetUp?: boolean; answers?: Answers } = {},
): CoreWizardStep {
  const skipSuggested =
    SKIPPED_BY_DEFAULT.includes(choice.id) && !(choice.id === 'where' && context.phoneSetUp === true);
  // Until PANT-3395 the model was part of "Where it runs": an answers file that skips that one skips both.
  const skipDefault = choice.id === 'model' && context.answers?.['where.skip'] === true;
  return {
    id: `choice.${choice.id}`,
    title: choice.title,
    help: choice.help,
    fields: [
      {
        name: `${choice.id}.skip`,
        label: 'Skip for now?',
        kind: 'boolean',
        required: true,
        default: skipDefault,
        ...(skipSuggested ? { suggested: true } : {}),
        labels: { yes: 'skip for now', no: 'set up now' },
      },
    ],
  };
}

export function setupGroup(capability: string): SetupChoice {
  switch (capability) {
    case CHANNEL_CAPABILITY:
    case NUMBERS_CAPABILITY:
    case VOICE_RUNTIME_CAPABILITY:
      return 'phone';
    case LLM_CAPABILITY:
      return 'model';
    case MEMORY_CAPABILITY:
    case 'stt':
    case 'tts':
      return 'where';
    case CHARACTER_CAPABILITY:
      return CHARACTER_CAPABILITY;
    default:
      return 'integrations';
  }
}

/**
 * The integrations the checklist lists first (PANT-3161): a calendar, booking and email. Every other one
 * (translation, meeting notes, sales outreach, contact book) is under "More tools", closed by default.
 */
export const MAIN_INTEGRATIONS: readonly string[] = Object.freeze([CALENDAR_CAPABILITY, 'booking', 'email']);

/**
 * The stack pieces (D75) a main choice asks while it is set up: the voice runtime with the phone, the
 * model in its own section and memory with where it runs. Every other piece is asked by "How it is built".
 */
export const SECTION_PIECES: Readonly<Record<string, SetupChoice>> = Object.freeze({
  [VOICE_RUNTIME_CAPABILITY]: 'phone',
  [LLM_CAPABILITY]: 'model',
  [MEMORY_CAPABILITY]: 'where',
});

/** Whether setup asks about `capability` per receptionist: `secrets` is always local, `storage` is install-level and room sound has its own step. */
export function isSetupCapability(capability: string): boolean {
  // `meeting_transcript` is a way into meetings, added with `meetings.joiners.add` (PANT-4312).
  return !['secrets', 'host', 'storage', 'room_sound', 'meeting_transcript'].includes(capability);
}

/**
 * What a type asks about: every capability but `secrets` (protected values always go to the local
 * secrets file). Memory is required; the others may stay without an adapter, which is what Enter
 * gives. A capability with no adapter in this build is reported as not available and skipped.
 */
function asks(memoryDefault: string | null): readonly CapabilityAsk[] {
  return Object.freeze(
    CAPABILITY_IDS.filter(isSetupCapability).map((capability): CapabilityAsk => {
      if (capability !== 'memory') return { capability, required: false };
      return memoryDefault === null
        ? { capability, required: true }
        : { capability, required: true, default: memoryDefault };
    }),
  );
}

/**
 * The receptionist types (D17), read from the settings model's presets: the id, the title, the
 * level and the memory adapter a new receptionist of the type starts on. A preset with no memory
 * adapter (B6.7) asks for one and has no default. Every type takes calls, so every type is asked
 * the recording question.
 */
export const TYPE_PRESETS: readonly TypePreset[] = Object.freeze(
  TYPE_IDS.map((id): TypePreset => {
    const preset = SETTINGS_PRESETS[id];
    return { id: preset.type, title: preset.title, level: preset.level, asks: asks(preset.memory), records: true };
  }),
);

/**
 * The type Enter gives, and what setup makes when nobody is asked: one that can answer questions once that is switched
 * on (PANT-3520). An `incoming-calls` one never can. It still answers nobody until a person says so.
 */
export const DEFAULT_TYPE: string = 'full' satisfies (typeof TYPE_IDS)[number];

/** The preset the answers name, or the default type's while the type is not answered yet. */
export function presetOf(answers: Answers): TypePreset {
  const preset =
    TYPE_PRESETS.find((candidate) => candidate.id === answers[TYPE_KEY]) ??
    TYPE_PRESETS.find((candidate) => candidate.id === DEFAULT_TYPE);
  if (preset === undefined) throw new Error(`the type table has no ${DEFAULT_TYPE} preset`);
  return preset;
}

function firstIssue(result: { success: boolean; error?: { issues: { message: string }[] } }): string | undefined {
  return result.success ? undefined : (result.error?.issues[0]?.message ?? 'not valid');
}

/**
 * Where the short name is used, said beside it in plain words (PANT-2741). A first wording that quoted
 * a terminal command slowed 13 of 19 simulated personas, most of them in the browser.
 */
export const SHORT_NAME_HELP =
  'Cardea uses it to tell things apart in its settings and files. We fill it in from the name, and most people keep it. Lowercase letters, digits and "-" only.';

export const IDENTITY_STEP: CoreWizardStep = {
  id: IDENTITY_STEP_ID,
  title: 'Who do they answer for?',
  // The name callers hear comes first; the short name for commands (the slug) follows it, filled in
  // from that name (persona simulation, PANT-2702 f03: "slug" stopped two personas in three, then
  // turning the name into lowercase with dashes did; PANT-2741).
  help: 'Your business name. For yourself and not a company, type Personal, or "Personal: " and your name. People hear the name when they get in touch, never the word Personal.',
  fields: [
    { name: BRAND_KEY, label: 'Business or personal name', kind: 'text', required: true },
    {
      name: SLUG_KEY,
      label: 'Short name',
      kind: 'text',
      required: true,
      help: SHORT_NAME_HELP,
      suggestedFrom: BRAND_KEY,
    },
    // A note to tell receptionists apart. The roles say that now (PANT-3395), so only a script gives it.
    { name: BLURB_KEY, label: 'What it is for, in one line', kind: 'text', required: false, silent: true, default: '' },
  ],
  // The same rules as `init` and `receptionist add`: the operations' own field schemas.
  check(answers) {
    const problems = [
      [SLUG_KEY, firstIssue(slugField.safeParse(answers[SLUG_KEY]))],
      [BRAND_KEY, firstIssue(brandField.safeParse(answers[BRAND_KEY]))],
      [BLURB_KEY, firstIssue(blurbField.safeParse(answers[BLURB_KEY] ?? ''))],
    ].flatMap(([key, problem]) => (problem === undefined ? [] : [`${key}: ${problem}`]));
    return problems.length === 0 ? undefined : problems.join('; ');
  },
};

/**
 * The identity step for these answers: once the name callers hear is answered, the short name is
 * suggested from it, clear of the receptionists in `taken` (the next free one on a clash). The
 * suggestion is preselected at the prompt and in the browser only; a script still has to give the
 * short name, so an answers file reads as it did.
 */
export function identityStep(answers: Answers, taken: readonly string[] = []): CoreWizardStep {
  const suggested = suggestShortName(answers[BRAND_KEY], taken);
  return {
    ...IDENTITY_STEP,
    fields: IDENTITY_STEP.fields.map((field) =>
      field.name === SLUG_KEY && suggested !== undefined ? { ...field, suggested } : field,
    ),
    // Every other role of the run is made under a short name of its own (steps/roles.ts).
    check: (given) => IDENTITY_STEP.check?.(given) ?? roleSlugProblem(given, taken),
  };
}

// Each type reads by its label and what it does, from adapters/labels.ts. Nineteen of thirty simulated
// personas hesitated between the types when they were listed by level (PANT-2702, f02).
export const TYPE_STEP: CoreWizardStep = {
  id: TYPE_STEP_ID,
  title: 'How much may it do on calls?',
  help: 'You can try it first. It answers no one on its own until you switch that on after setup.',
  fields: [
    {
      name: TYPE_KEY,
      label: 'Type',
      kind: 'choice',
      required: true,
      choices: TYPE_PRESETS.map((preset) => preset.id),
      default: DEFAULT_TYPE,
    },
  ],
};

export const REVIEW_STEP: CoreWizardStep = {
  id: REVIEW_STEP_ID,
  title: 'Check your answers',
  help: 'This is what will be made. Nothing is saved until you confirm.',
  fields: [],
};

export const APPLY_STEP: CoreWizardStep = {
  id: APPLY_STEP_ID,
  title: 'Make it',
  fields: [],
};

export const VERIFY_STEP: CoreWizardStep = {
  id: VERIFY_STEP_ID,
  title: 'Check that it works',
  fields: [],
};

/** What an adapter answer reads as: its id, or "none". */
export function shownAdapter(adapter: string | null | undefined): string {
  return adapter === null || adapter === undefined || adapter === 'none' ? 'none' : adapter;
}

/** One piece of the stack as the "How it is built" step and the review list it: group, piece, adapter, why. */
export function stackRowLine(row: StackRow): string {
  const value = row.adapterLabel;
  const why =
    row.state === 'recommended'
      ? ' (recommended)'
      : row.state === 'skipped'
        ? ` (${row.from} skipped)`
        : ` (chosen${row.from === undefined ? '' : ` in ${row.from}`}; recommended: ${row.recommendedLabel})`;
  return `${row.group} · ${row.label}: ${value}${why}`;
}

/**
 * What a key the review lists as not set is for, and what the receptionist does without it, by the
 * capability of the adapter that asks for it (PANT-2742, f29: seven of thirty simulated personas would not
 * create a receptionist that listed keys as "not set" with nothing on what to do).
 */
const KEY_PURPOSE: Readonly<Record<string, { for: string; without: string }>> = Object.freeze({
  [NUMBERS_CAPABILITY]: {
    for: 'lets Cardea use your phone carrier account for the number',
    without: 'answers no phone calls',
  },
  [CHANNEL_CAPABILITY]: {
    for: 'lets Cardea take calls through your phone carrier',
    without: 'answers no phone calls',
  },
  [VOICE_RUNTIME_CAPABILITY]: { for: 'lets it hear and speak on calls', without: 'answers no phone calls' },
  llm: {
    for: 'lets your assistants think and talk with the model you chose',
    without: 'cannot hold a conversation',
  },
  stt: { for: 'turns what callers say into text', without: 'cannot understand callers' },
  tts: { for: 'gives the receptionist its voice', without: 'speaks with no voice of its own' },
  [CALENDAR_CAPABILITY]: {
    for: 'lets it read your free times and book in your calendar',
    without: 'books nothing in your calendar',
  },
  [MEMORY_CAPABILITY]: { for: 'connects the memory you chose', without: 'remembers nothing between conversations' },
  embeddings: { for: 'lets it search what it remembers', without: 'cannot search what it remembers' },
});

/** What a receptionist does without the key of `capability` until it is given, as the review says it. */
export function keyWithout(capability: string): string | undefined {
  return KEY_PURPOSE[capability]?.without;
}

/** The capability of an adapter field: an adapter id starts with its capability (`llm.google`). */
function capabilityOf(fieldName: string): string {
  return fieldName.split('.')[0] ?? fieldName;
}

/** A plain label: the field's own, without the question mark or colon a prompt ends on. */
function plainLabel(label: string): string {
  return label.replace(/[?:]\s*$/, '');
}

/** The review's stack: how it was set, one line per piece by name, and how to change one piece later. */
function stackReview(steps: readonly PlanStep[], answers: Answers, surface: ReviewSurface): string[] {
  const rows = steps.find((step) => step.stack !== undefined)?.stack;
  if (rows === undefined) return [];
  const how = answers['stack.recommended'] === false ? 'chosen piece by piece' : 'the recommended set';
  // Making it now and talking first asked nothing about the parts, so the review does not list them (PANT-3395).
  if (answers['talk.first'] === true && answers['stack.recommended'] !== false) return [`How it is built: ${how}`];
  if (surface === 'browser')
    return [
      `How it is built: ${how}`,
      ...rows.filter((row) => row.state !== 'skipped').map(stackRowLine),
      'After setup, open Settings and choose a service under Connections to change it.',
    ];
  return [
    `How it is built: ${how}`,
    ...rows.map(stackRowLine),
    `To change one piece later, in the terminal: cardea settings wizard ${String(answers[SLUG_KEY])} <piece>`,
    'To change where data is kept, in the terminal: cardea settings install set storage_adapter <adapter>',
  ];
}

/** A model's key that may stay empty: a model on your own computer usually has none (PANT-3395). */
export const isOptionalKey = (field: Pick<PlanField, 'name' | 'kind' | 'required'>): boolean =>
  field.kind === 'secret' && !field.required && capabilityOf(field.name) === LLM_CAPABILITY;

/**
 * The browser's "Connect these next" card (PANT-3458, f58): one line per part left for later, what it gives and
 * where its button is in Settings → Connections (the rows of `CONNECTION_LABELS`).
 */
const browserConnect: Record<SetupChoice, string> = {
  model: 'lets your assistants think and talk. Press Connect beside AI model',
  phone: 'gives you a number people can call. Press Connect beside Phone line and messages',
  where: 'runs it on this computer and keeps its memory here until you change it. Press Change beside Memory',
  integrations:
    'lets it read your meeting invitations and book times. Press Connect beside Meeting invitations or Booking calendar',
  character: 'gives it a picture for video meetings and a voice of its own. Press Connect beside Face',
};

export type ReviewSurface = 'terminal' | 'browser';

/**
 * What the browser's review says about the keys still needed, once (PANT-3458, f114): the finished page has a box for
 * each one, and by then the assistant is made.
 */
export const BROWSER_MODEL_KEY_LINE =
  'The next page has a box for each key and a link to where to get it. The assistant already exists by then.';

/** The browser review's card of the parts left for later (PANT-3458, f58). */
export const CONNECT_SECTION_TITLE = 'Connect these next';

/** The browser review's first card for a new receptionist: what pressing Create does (PANT-3458, f77). */
export const CREATE_SECTION_TITLE = 'When you press Create';
const CREATE_LINE = 'Cardea makes the assistant. Then you can talk to it here in the browser, by voice or by typing.';

/** The card's lines; it promises no charge only when the answers name no number to buy and no server to rent. */
export function createSectionLines(answers: Answers): string[] {
  const number = answers[PHONE_NUMBER_KEY];
  const buys = answers[PHONE_BUY_KEY] === 'first_match' || (typeof number === 'string' && number.trim() !== '');
  return buys || wantsRental(answers) ? [CREATE_LINE] : [CREATE_LINE, 'Creating it charges nothing.'];
}

/** Where a model runs, by its adapter: on your own computer, or online at the company that makes it (PANT-3458, f14). */
const MODEL_COMPANY: Readonly<Record<string, string>> = Object.freeze({
  'llm.google': 'Google',
  'llm.openai': 'OpenAI',
  'llm.anthropic': 'Anthropic',
});

/**
 * The provider whose account a key belongs to, by the adapter id's second part, so the browser names the account in
 * plain words before the provider's own term (PANT-3458, f116).
 */
const KEY_PROVIDER: Readonly<Record<string, string>> = Object.freeze({
  twilio: 'Twilio',
  'phone-twilio': 'Twilio',
  plivo: 'Plivo',
  'phone-plivo': 'Plivo',
  signalwire: 'SignalWire',
  'phone-signalwire': 'SignalWire',
  telnyx: 'Telnyx',
  'phone-telnyx': 'Telnyx',
  bandwidth: 'Bandwidth',
  'phone-bandwidth': 'Bandwidth',
  calendly: 'Calendly',
  calcom: 'Cal.com',
  google: 'Google',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  deepgram: 'Deepgram',
  elevenlabs: 'ElevenLabs',
});

/** A key's account in plain words ("Your Twilio account ID"), or `undefined` for a provider it does not know. */
export function plainKeyName(fieldName: string): string | undefined {
  const [, adapter, name] = fieldName.split('.');
  const provider = adapter === undefined ? undefined : KEY_PROVIDER[adapter];
  if (provider === undefined || name === undefined) return undefined;
  if (name === 'ACCOUNT_SID' || name === 'AUTH_ID' || name === 'ACCOUNT_ID' || name === 'PROJECT_ID')
    return `Your ${provider} account ID`;
  if (name === 'AUTH_TOKEN' || name === 'API_SECRET') return `Your ${provider} account’s secret token`;
  return `A key from your ${provider} account`;
}

/**
 * Keys of one account that two adapters each ask for (PANT-3458, f117): Calendly as calendar and as booking takes one
 * personal access token with both sets of scopes. They stay two stored secrets; the browser's review lists them once.
 */
const SHARED_KEYS: readonly { fields: readonly [string, string]; line: string }[] = Object.freeze([
  {
    fields: ['calendar.calendly.PERSONAL_ACCESS_TOKEN', 'booking.calendly.PERSONAL_ACCESS_TOKEN'],
    line: `A key from your Calendly account (Personal access token): one key for both, so it reads your free times and books meetings through Calendly. Give it these scopes: ${[...CALENDLY_REQUIRED_SCOPES, ...BOOKING_CALENDLY_REQUIRED_SCOPES].join(', ')}.`,
  },
]);

function keyLines(
  steps: readonly PlanStep[],
  answers: Answers,
  named: (value: string) => string,
  surface: ReviewSurface = 'terminal',
): string[] {
  const missing = steps
    .filter((step) => !step.skipField)
    .flatMap((step) => step.fields)
    .filter((field) => {
      if (field.kind !== 'secret' || isOptionalKey(field)) return false;
      const value = answers[field.name];
      if (value === SECRET_LATER) return field.later !== undefined;
      return field.silent !== true && (value === undefined || value === '');
    });
  if (missing.length === 0) return [];
  const slug = answers[SLUG_KEY];
  const browser = surface === 'browser';
  const missingNames = new Set(missing.map((field) => field.name));
  // One account's key asked by two adapters is one line in the browser (f117), on the first of the two.
  const shared = browser ? SHARED_KEYS.filter((pair) => pair.fields.every((name) => missingNames.has(name))) : [];
  const lines = missing.flatMap((field) => {
    const pair = shared.find((one) => one.fields.includes(field.name));
    if (pair !== undefined) {
      if (pair.fields[0] !== field.name) return [];
      return [
        `${pair.line} Setup finishes without it; until it is given, ${String(slug)} books nothing in your calendar.`,
      ];
    }
    const capability = field.later ?? capabilityOf(field.name);
    const adapter = field.name.split('.').slice(0, 2).join('.');
    const purpose = KEY_PURPOSE[capability] ?? {
      for: `connects ${named(adapter)}`,
      without: `does not use ${named(adapter)}`,
    };
    const source =
      adapter === 'numbers.twilio' || adapter === 'numbers.plivo'
        ? ' Find the account ID and secret token on your phone provider’s dashboard.'
        : '';
    const model = capability === LLM_CAPABILITY;
    const plain = browser ? plainKeyName(field.name) : undefined;
    const name =
      plain === undefined ? `${plainLabel(field.label)} (${named(adapter)})` : `${plain} (${plainLabel(field.label)})`;
    const head = `${name}: ${purpose.for}.${source} Setup finishes without it; until it is given, ${model ? 'your assistants' : String(slug)} ${purpose.without}.`;
    if (browser) return [head];
    return [
      `${head} ${model ? 'Paste it in the browser once setup is done, or type' : 'Type'} it in the terminal: ${laterCommand(slug, capability)}`,
    ];
  });
  const later = keysLeftForLater(answers);
  const intro = `You can finish setup now and add keys later. Keys still needed: ${lines.length}.`;
  if (browser)
    return [
      intro,
      BROWSER_MODEL_KEY_LINE,
      ...lines,
      ...(later
        ? ['Then open Settings and choose Phone line and messages under Connections to finish the phone.']
        : []),
    ];
  return [
    intro,
    'After setup, open Terminal on the computer running Cardea. This is the window where you type commands. If someone installed Cardea for you, ask them to help.',
    'Copy each different command below once, press Enter and follow the questions. Enter keys only when asked, never in the browser or as part of a command.',
    ...lines,
    ...(later ? [`Then finish the phone: cardea settings wizard ${String(slug)} phone`] : []),
  ];
}

/**
 * The review's lines for where the model runs (PANT-3458, f14): read from the model chosen, not the earlier answer,
 * and when a model online follows "on your own computer", that each conversation is sent to its company.
 * `undefined` while no model is chosen: the answer reads as it is.
 */
function modelPlaceLines(answers: Answers, named: (value: string) => string): string[] | undefined {
  const adapter = answers['adapters.llm'];
  if (typeof adapter !== 'string' || adapter === '' || adapter === 'none') return undefined;
  if (adapter === LOCAL_MODEL_ADAPTER) return ['Where the model runs: On your own computer or server'];
  const company = MODEL_COMPANY[adapter] ?? named(adapter);
  return [
    `Where the model runs: online, at ${company}`,
    ...(answers[WHERE_MODELS_KEY] === 'local'
      ? [`You chose your own computer, but ${named(adapter)} runs online: each conversation is sent to ${company}.`]
      : []),
  ];
}

/** One card of the review: a section's title and its decisions, one line each (PANT-3165). */
export interface ReviewSection {
  title: string;
  lines: string[];
}

/** The review card of the keys still to be typed at a terminal; its lines carry their own heading. */
export const KEYS_SECTION_TITLE = 'Keys still needed';
/** The review card of the stack; its first line names it ("How it is built: the recommended set"). */
export const STACK_SECTION_TITLE = 'How it is built';
/** The review's last card, in a full setup: what it costs a month (PANT-3164). Its line says what it is. */
export const COST_SECTION_TITLE = 'What it costs';
/** The browser review's last card: what the terminal prints under its review (PANT-3395). */
export const NOTES_SECTION_TITLE = 'Good to know';
/** Cards whose first line already names them: the terminal does not print their titles as well. */
const SELF_NAMED: ReadonlySet<string> = new Set([KEYS_SECTION_TITLE, STACK_SECTION_TITLE, COST_SECTION_TITLE]);

/** The character's adapter: the review reads the character from the mode the operator chose instead. */
const CHARACTER_CHOICE_KEY = `adapters.${CHARACTER_CAPABILITY}`;
const CHARACTER_MODE_KEY = `${CHARACTER_CAPABILITY}.mode`;

/**
 * Whether an answer is a decision the review shows (PANT-3165, walkthrough #7): an answer left empty is
 * not, nor is an adapter left at none, nor a field the plan fills in without asking while it holds its default.
 */
function decided(field: PlanField, value: AnswerValue | undefined): boolean {
  if (value === undefined || value === '') return false;
  // An integration not taken ("Translation: None") is no decision to read back.
  if (field.name.startsWith('adapters.') && value === 'none') return false;
  // Meet's own captions are what a receptionist starts with; Google listening costs money and sends audio, so it is read back.
  if (field.name === 'meetings.hearing' && value === 'captions') return false;
  // "Add another assistant" and "talk to it first" steer the wizard; they are not part of what is made.
  if (/^assistant\.\d+\.more$/.test(field.name) || field.name === 'talk.first') return false;
  return field.silent !== true || field.default === undefined || String(value) !== String(field.default);
}

/**
 * The review page, in plain words (PANT-2742), one card per section with only its decisions (PANT-3165):
 * the keys still to be typed first, then every answered field of the plan under the choice that asked it,
 * by its label, with an adapter or type shown by its name. A protected value is shown as set or listed
 * with the keys; its value is not in the answers and cannot be printed from here. One that is never asked
 * is left out: it is settled after the review. An answer left empty, a default the plan filled in
 * without asking, and the character's adapter (the character mode says it) are left out too.
 * `titles` names adapters by id; an id it does not know is shown as it is.
 */
export function reviewSections(
  steps: readonly PlanStep[],
  answers: Answers,
  titles: ReadonlyMap<string, string> = new Map(),
  surface: ReviewSurface = 'terminal',
): ReviewSection[] {
  const named = (value: string) =>
    value === 'none'
      ? 'none'
      : (titles.get(value) ?? TYPE_PRESETS.find((preset) => preset.id === value)?.title ?? value);
  const shown = (field: PlanField, value: AnswerValue): string => {
    if (typeof value === 'boolean') return (value ? field.labels?.yes : field.labels?.no) ?? (value ? 'yes' : 'no');
    if (field.kind === 'multi')
      return pickedOf(value)
        .map((id) => field.options?.find((option) => option.value === id)?.label ?? id)
        .join(', ');
    if (field.kind !== 'choice') return String(value);
    return (
      optionWords(field.name, String(value))?.label ??
      field.options?.find((option) => option.value === String(value))?.label ??
      named(String(value))
    );
  };
  const stackIndex = SETUP_CHOICES.length;
  const asksMode = steps.some((step) => step.fields.some((field) => field.name === CHARACTER_MODE_KEY));
  const keys = keyLines(steps, answers, named, surface);
  const sections: ReviewSection[] = keys.length === 0 ? [] : [{ title: KEYS_SECTION_TITLE, lines: keys }];
  const browser = surface === 'browser';
  // The browser lists every part left for later on one card (f58); talking first left them, the person did not.
  let connect: string[] | undefined;
  const toConnect = (): string[] => {
    if (connect !== undefined) return connect;
    connect = [
      answers['talk.first'] === true
        ? 'You can talk to it without these. Connect each one when you want it, in Settings → Connections.'
        : 'You left these for later. Connect each one when you want it, in Settings → Connections.',
    ];
    sections.push({ title: CONNECT_SECTION_TITLE, lines: connect });
    return connect;
  };
  const under = (title: string): string[] => {
    const last = sections.at(-1);
    if (last !== undefined && last.title === title) return last.lines;
    const section: ReviewSection = { title, lines: [] };
    sections.push(section);
    return section.lines;
  };
  for (const step of steps) {
    if (step.stack !== undefined) {
      under(STACK_SECTION_TITLE).push(...stackReview(steps, answers, surface));
      continue;
    }
    const choice = step.choiceIndex === undefined ? undefined : SETUP_CHOICES[step.choiceIndex];
    if (step.skipField) {
      if (choice !== undefined && answers[step.skipField] === true) {
        if (browser) toConnect().push(`${choice.title}: ${browserConnect[choice.id]}.`);
        else
          under(choice.title).push(
            `Skipped for now. To set it up later, in the terminal: cardea settings wizard ${String(answers[SLUG_KEY])} ${choice.capability}`,
          );
      }
      continue;
    }
    const fields = step.fields.filter((field) => {
      // The stack lines already name each piece's adapter.
      if (
        step.choiceIndex === stackIndex &&
        (field.name.startsWith('adapters.') || field.name === STORAGE_ADAPTER_KEY)
      ) {
        return false;
      }
      if (asksMode && field.name === CHARACTER_CHOICE_KEY) return false;
      const value = answers[field.name];
      if (field.kind !== 'secret') return decided(field, value);
      return value !== undefined && value !== '' && value !== SECRET_LATER;
    });
    if (fields.length === 0) continue;
    // The assistants and roles steps share one card, under their section's title (PANT-3336).
    const lines = under(
      step.choiceIndex === stackIndex ? STACK_SECTION_TITLE : (choice?.title ?? step.section?.title ?? step.title),
    );
    for (const field of fields) {
      const value = answers[field.name] as AnswerValue;
      const place = field.name === WHERE_MODELS_KEY ? modelPlaceLines(answers, named) : undefined;
      if (place !== undefined) {
        lines.push(...place);
        continue;
      }
      const secret = value === SECRET_AT_APPROVAL ? 'you type it in the page when you approve this change' : 'set';
      lines.push(`${plainLabel(field.label)}: ${field.kind === 'secret' ? secret : shown(field, value)}`);
      // Without the old question (PANT-3459), where the model runs follows the model chosen.
      if (field.name === 'adapters.llm' && answers[WHERE_MODELS_KEY] === undefined)
        lines.push(...(modelPlaceLines(answers, named) ?? []));
    }
  }
  const audio = audioLines(answers);
  if (audio.length > 0) sections.push({ title: AUDIO_SECTION_TITLE, lines: audio });
  // What it costs a month, after what it is (PANT-3164).
  const cost = monthlyCostLine(steps, answers);
  if (cost !== undefined) sections.push({ title: COST_SECTION_TITLE, lines: [cost] });
  return sections.filter((section) => section.lines.length > 0);
}

export const AUDIO_SECTION_TITLE = 'Where the audio goes';
export const NOTHING_LEAVES = 'Neither the audio nor the text leaves your own machines.';
const SPEECH_PROVIDER_KEY = 'voice_runtime.livekit.stt_provider';

/**
 * Parts that keep everything on the operator's own computer or server (PANT-3460). Any other chosen adapter
 * (a phone company, an online calendar, a hosted model or memory) sends something to someone else.
 */
const STAYS_HOME: ReadonlySet<string> = new Set([
  LOCAL_MODEL_ADAPTER,
  'embeddings.openai-compatible',
  'voice_runtime.livekit',
  'memory.builtin',
  'secrets.local',
  'storage.local',
  'storage.folder',
  'character.local',
  'room_sound.clips',
  'translation.llm',
  'contacts_sink.none',
  'crm.none',
  'contact_check.none',
  'lookup.none',
]);

/**
 * What receives the audio, for the review (PANT-3460): OpenAI or the operator's own speech server. With a
 * local model and local speech it also says that nothing leaves the operator's machines, but only when every
 * chosen part keeps it there: a phone company, an online calendar or any other online part does not, and nor
 * does a server at a public address, which may be a company's; the line then names the address instead.
 */
export function audioLines(answers: Answers): string[] {
  const voice = voiceLine(answers);
  const speech = answers[SPEECH_PROVIDER_KEY];
  if (typeof speech !== 'string' || speech === '') return voice === undefined ? [] : [voice];
  if (speech !== LOCAL_SPEECH) return [AUDIO_TO_OPENAI, ...(voice === undefined ? [] : [voice])];
  const server = answers['voice_runtime.livekit.baseUrl'];
  if (typeof server === 'string' && !onOwnNetwork(server))
    return [audioReceiver({ provider: LOCAL_SPEECH, baseUrl: server }), ...(voice === undefined ? [] : [voice])];
  if (voice !== undefined) return [AUDIO_STAYS, voice];
  return everyPartStaysHome(answers) ? [AUDIO_STAYS, NOTHING_LEAVES] : [AUDIO_STAYS];
}

/** The company each speech adapter sends the receptionist's words to (PANT-3533). */
const VOICE_RECEIVERS: Readonly<Record<string, string>> = Object.freeze({
  'tts.openai': 'OpenAI',
  'tts.google': 'Google',
  'tts.elevenlabs': 'ElevenLabs',
  'tts.deepgram': 'Deepgram',
  'tts.cartesia': 'Cartesia',
});

/** Whether a speech server of the operator's own keeps the receptionist's words on their computer or network. */
function voiceServerAtHome(answers: Answers): boolean {
  const address = answers['tts.openai-compatible.baseUrl'];
  return typeof address !== 'string' || address === '' || onOwnNetwork(address);
}

/**
 * Who receives what the receptionist says, by the chosen speech adapter (PANT-3533). Nothing when no voice is
 * chosen, or when the speech server of the operator's own is on their own computer or network.
 */
function voiceLine(answers: Answers): string | undefined {
  const tts = answers['adapters.tts'];
  if (typeof tts !== 'string' || tts === '' || tts === 'none') return undefined;
  const company = VOICE_RECEIVERS[tts];
  if (company !== undefined) return `${company} receives what the receptionist says, to speak it.`;
  if (tts === 'tts.openai-compatible') {
    if (voiceServerAtHome(answers)) return undefined;
    return `What the receptionist says goes to your speech server at ${speechHost(String(answers['tts.openai-compatible.baseUrl']))}.`;
  }
  return `The voice ${tts} receives what the receptionist says.`;
}

function everyPartStaysHome(answers: Answers): boolean {
  if (answers['adapters.llm'] !== LOCAL_MODEL_ADAPTER) return false;
  // Unanswered, both start at an address on this computer.
  for (const server of [`${LOCAL_MODEL_ADAPTER}.baseUrl`, 'embeddings.openai-compatible.baseUrl']) {
    const address = answers[server];
    if (typeof address === 'string' && address !== '' && !onOwnNetwork(address)) return false;
  }
  if (answers['reach.phone'] === true) return false;
  const number = answers[PHONE_NUMBER_KEY];
  if (typeof number === 'string' && number !== '') return false;
  return Object.entries(answers).every(([key, value]) => {
    if (!(key.startsWith('adapters.') || key === STORAGE_ADAPTER_KEY)) return true;
    if (value === undefined || value === 'none' || value === '') return true;
    if (value === 'tts.openai-compatible') return voiceServerAtHome(answers);
    return typeof value === 'string' && STAYS_HOME.has(value);
  });
}

/**
 * The review cards as the terminal prints them: each card's title on a line of its own, then its lines.
 * The keys, the stack and the cost cards open with a line that names them, so their titles are not repeated.
 */
export function reviewText(sections: readonly ReviewSection[]): string[] {
  return sections.flatMap((section) =>
    SELF_NAMED.has(section.title) ? section.lines : [section.title, ...section.lines],
  );
}

/** The review page as the terminal prints it. */
export function reviewLines(
  steps: readonly PlanStep[],
  answers: Answers,
  titles: ReadonlyMap<string, string> = new Map(),
): string[] {
  return reviewText(reviewSections(steps, answers, titles));
}
