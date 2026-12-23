// The ways into a setup interview (S16-11, D105). The interview runs wherever a conversation can: the local
// voice page, which needs nothing but a model and a voice; a call to the person's own phone; a booked
// meeting; or typed. The setup page offers only the ways that work on this install, each with what it
// needs when it does not. A person's first booking on a setup link is the intake call: its title and its
// invitation say so, and what to have ready. Every later booking by the same person is an ordinary call.
//
// Nothing here reads what anybody said: what decides a way is which adapters are set, and what decides the
// intake call is whether the attendee's address already has one.

export const INTAKE_WAYS = ['talk_now', 'call_me', 'book_a_time', 'type_instead'] as const;
export type IntakeWay = (typeof INTAKE_WAYS)[number];

/** What the setup page calls each way. */
export const WAY_LABELS: Readonly<Record<IntakeWay, string>> = Object.freeze({
  talk_now: 'Talk now',
  call_me: 'Call me',
  book_a_time: 'Book a time',
  type_instead: 'Type instead',
});

/**
 * The adapters of a receptionist that decide the ways in: capability to adapter id, null when none.
 * `browser_voice` is the runtime of the local voice page, which may be held beside a phone runtime.
 */
export type WayFacts = Readonly<Record<string, string | null | undefined>>;

/** The voice runtime the local voice page runs on (`cardea talk --voice`). */
export const BROWSER_VOICE_RUNTIME = 'voice_runtime.livekit';

export interface WayIn {
  way: IntakeWay;
  label: string;
  works: boolean;
  /** How to start it when it works; what is missing when it does not. Fixed text with the slug. */
  how: string;
}

const isPhone = (adapter: string | null | undefined): boolean =>
  typeof adapter === 'string' && adapter.startsWith('channel.phone');

/** This build places no call of its own: a receptionist answers calls and joins meetings, it does not dial out. */
export const CALLS_OUT = false;

/**
 * Every way in, with whether it works here. A model is enough to type; a model and a voice are enough to
 * talk now, with nothing else set up. Calling the person needs a phone line and a build that dials out;
 * booking needs a calendar to book in.
 */
export function waysIn(slug: string, facts: WayFacts, callsOut = CALLS_OUT): WayIn[] {
  const model = (facts.llm ?? null) !== null;
  const voice = (facts.voice_runtime ?? null) !== null;
  const browserVoice = facts.voice_runtime === BROWSER_VOICE_RUNTIME || facts.browser_voice === BROWSER_VOICE_RUNTIME;
  const phone = isPhone(facts.channel);
  const booking = (facts.booking ?? null) !== null;
  const needModel = `It needs a model: run cardea settings wizard ${slug} llm.`;
  const needVoice = `It needs a voice: run cardea settings wizard ${slug} voice_runtime.`;
  const first = (...needs: [boolean, string][]): string => needs.find(([there]) => !there)?.[1] ?? '';
  const one = (way: IntakeWay, needs: [boolean, string][], how: string): WayIn => {
    const missing = first(...needs);
    return { way, label: WAY_LABELS[way], works: missing === '', how: missing === '' ? how : missing };
  };
  return [
    one(
      'talk_now',
      [
        [model, needModel],
        [browserVoice, `It needs browser voice: run cardea settings wizard ${slug} voice_runtime.`],
      ],
      `Run cardea talk ${slug} --voice --intake <name> and open the link it prints.`,
    ),
    one(
      'call_me',
      [
        [model, needModel],
        [voice, needVoice],
        [phone, `It needs a phone number: run cardea settings wizard ${slug} phone.`],
        [callsOut, 'This version does not call out yet; talk now or book a time instead.'],
      ],
      `The receptionist's number calls you.`,
    ),
    one(
      'book_a_time',
      [
        [model, needModel],
        [voice, needVoice],
        [booking, `It needs a calendar to book in: run cardea settings wizard ${slug} booking.`],
      ],
      `Run cardea booking create ${slug} --setup-link with the time and your address; the invitation says it is the setup call.`,
    ),
    one('type_instead', [[model, needModel]], `Run cardea talk ${slug} --intake <name> and type.`),
  ];
}

/** What a person is asked to have ready for the setup call. Fixed text, the same for everybody. */
export const INTAKE_READY: readonly string[] = Object.freeze([
  'What the company does and who gets in touch.',
  'Who calls should go to, and how to reach them.',
  'The questions people ask most, with your answers.',
  'When you take meetings, and for how long.',
  'Calls you never want put through.',
]);

export const INTAKE_TITLE_PREFIX = 'Setup call';

/** The most an invitation note holds (the booking contract's cap). */
const NOTE_MAX = 500;
const TITLE_MAX = 200;

/**
 * The title and invitation of an intake call. What was asked for is kept: the title after the marker, the
 * note after what to have ready, cut to what still fits.
 */
export function intakeInvitation(title: string, note: string | undefined): { title: string; note: string } {
  const marked = title.startsWith(INTAKE_TITLE_PREFIX) ? title : `${INTAKE_TITLE_PREFIX}: ${title}`;
  const text = [
    'This is your setup call: the receptionist asks about your company and drafts how it answers for you. Nothing changes until you confirm it.',
    `Please have ready:\n${INTAKE_READY.map((line) => `- ${line}`).join('\n')}`,
    'Never say a password on the call.',
  ].join('\n\n');
  const extra = note?.trim() ?? '';
  const room = NOTE_MAX - text.length - 2;
  return {
    title: marked.slice(0, TITLE_MAX),
    note: extra === '' || room <= 0 ? text : `${text}\n\n${extra.slice(0, room)}`,
  };
}
