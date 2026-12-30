// What the setup interview asks about (S16-09, D105): the checklist, its order, the question for each
// item and the default offered when somebody is unsure. All fixed text in code. The model words its own
// questions; these are said when it has none, or when it asks for something already answered.

/** Items about the whole company, in the order they are asked. */
export const COMPANY_ITEMS = [
  'business',
  'company_name',
  'callers',
  'how_many',
  'people',
  'may_say',
  'never_say',
  'hand_over',
  'hand_over_to',
  'booking',
  'hours',
  'time_zone',
  'unknown',
  'tone',
  'name',
  'voice',
  'other',
] as const;
/** Items asked for each receptionist. */
export const OWN_ITEMS = ['purpose', 'call_kinds', 'levels'] as const;

export type CompanyItem = (typeof COMPANY_ITEMS)[number];
export type OwnItem = (typeof OWN_ITEMS)[number];
export type ItemId = CompanyItem | OwnItem;
export const ITEM_IDS = [...COMPANY_ITEMS, ...OWN_ITEMS] as const satisfies readonly ItemId[];

/** A choice code reads from an answer, beside its words. */
export const CHOICES = ['outside', 'inside', 'both', 'off', 'hold', 'book', 'casual', 'polished', 'brief'] as const;
export type Choice = (typeof CHOICES)[number];

const CHOICES_OF: Partial<Record<ItemId, readonly Choice[]>> = {
  levels: ['outside', 'inside', 'both'],
  booking: ['off', 'hold', 'book'],
  tone: ['casual', 'polished', 'brief'],
};

/** The choice as it applies to `item`; undefined when the item takes none or the model named another item's. */
export function choiceFor(item: ItemId, choice: Choice | null | undefined): Choice | undefined {
  return choice && CHOICES_OF[item]?.includes(choice) ? choice : undefined;
}

export interface ItemText {
  /** What the item is, for the model. */
  about: string;
  /** The question, `{who}` standing for the receptionist it is about. */
  ask: string;
  /** Asked the second time, when the first got no answer; it offers the default. */
  again: string;
  /** What is assumed when nobody knows. */
  fallback: string;
  choice?: Choice;
  /** Never skipped for want of time. */
  needed?: true;
  /** The fallback only says that nothing was given: it is never read out or taken as an answer. */
  blank?: true;
  /** Asked once; without an answer it stays open. */
  once?: true;
}

export const ITEMS: Readonly<Record<ItemId, ItemText>> = Object.freeze({
  business: {
    about: 'what the company or person does',
    ask: 'To start with, is this for a company, or just for you? If it is for a company, what does your company do?',
    again: 'In a sentence or two, how would you describe your work to somebody new?',
    fallback: 'Not described yet',
    needed: true,
    blank: true,
  },
  company_name: {
    about:
      'what the company is called (never the name of the receptionist); "Personal", or "Personal: " and their name, when it is for one person and no company',
    ask: 'What is your company called?',
    again: 'And the name of the company, the way callers know it?',
    fallback: 'Not given yet',
    needed: true,
    blank: true,
  },
  callers: {
    about: 'who gets in touch and why',
    ask: 'Who usually gets in touch with you, and what do they want?',
    again: 'Think of the last few calls you had. Who were they from?',
    fallback: 'New and existing customers with questions',
  },
  how_many: {
    about: 'how many receptionists are wanted and what each is for',
    ask: 'Would one receptionist cover all of that, or would you split it between a few?',
    again: "If you're not sure, I'd start with one that answers everybody. Shall we do that?",
    fallback: 'One receptionist that answers everybody',
    needed: true,
  },
  people: {
    about: 'who counts as inside (staff, partners) and who is outside',
    ask: 'Who counts as one of your own people when they call, and who is an outsider?',
    again: "I'd treat your staff as your own people and everybody else as outside. Is that right?",
    fallback: 'Staff are inside; everybody else is outside',
  },
  may_say: {
    about:
      'facts a receptionist may freely tell a caller, such as opening hours or where they are; "it can tell people ..." always belongs here, never under call_kinds',
    ask: 'What can it happily tell anybody who calls, such as your hours or where you are?',
    again: "I'd keep it to what is already on your website. Does that work?",
    fallback: 'Only what is already public, such as on the website',
  },
  never_say: {
    about: 'everything that must never be said to a caller, each point of it',
    ask: 'Is there anything a receptionist must never talk about?',
    again: "I'd keep prices, private details and other customers off limits. Would you add anything?",
    fallback: 'Private details, internal matters and other customers',
  },
  hand_over: {
    about: 'which calls always go to a person',
    ask: 'Which calls should always go straight to a person?',
    again: "I'd pass on complaints and anything urgent, and take a message for the rest. Sound right?",
    fallback: 'Complaints and urgent calls go to a person; a message is taken for the rest',
  },
  hand_over_to: {
    about: 'who takes the calls that go to a person: a name or a role, never a phone number',
    ask: 'And who takes those calls?',
    again: 'And who takes those calls?',
    fallback: 'Not named yet',
    blank: true,
    once: true,
  },
  booking: {
    about: 'whether it books appointments: off, hold (a person confirms each) or book (straight in)',
    ask: 'Should it book appointments for you, or just take the request?',
    again: "I'd let it hold a time and have you confirm each one. Shall we start like that?",
    fallback: 'It holds a time and a person confirms it',
    choice: 'hold',
  },
  hours: {
    about: 'working hours and days off',
    ask: "What are your working hours? I'd go by {zone}, if that is right for you.",
    again: "I'd go with Monday to Friday, nine to five, {zone}. Is that close?",
    fallback: 'Monday to Friday, nine to five',
  },
  time_zone: {
    about: 'the time zone of those hours, only when they said it or said yes to the one suggested',
    ask: 'And is that {zone}?',
    again: 'And is that {zone}?',
    fallback: 'The time zone of this computer',
    once: true,
  },
  unknown: {
    about: 'what it does when it does not know the answer',
    ask: "What should it do when it doesn't know the answer?",
    again: "I'd have it say so and take a message. Is that all right?",
    fallback: 'It says it does not know and takes a message',
  },
  tone: {
    about:
      'how it sounds, in their words, and one of casual (relaxed, friendly, warm or calm), polished (formal) or brief (to the point)',
    ask: 'How should it sound: relaxed, polished, or short and to the point?',
    again: "I'd make it relaxed and friendly. Good with you?",
    fallback: 'Relaxed and friendly',
    choice: 'casual',
  },
  name: {
    about: 'the name the receptionist itself goes by (never the company name)',
    ask: 'What name should it go by when it answers?',
    again: "It can simply say it's your assistant. Shall we leave it at that?",
    fallback: 'No name of its own: it says it is the assistant',
  },
  voice: {
    about: 'what kind of voice it has',
    ask: 'Do you have a kind of voice in mind for it?',
    again: "I'd pick a warm, clear voice, and you can change it after hearing it. All right?",
    fallback: 'A warm, clear voice, chosen by listening in the setup wizard',
  },
  other: {
    about: 'anything else they want to add; asked last',
    ask: 'Is there anything I have not asked that a good receptionist should know?',
    again: 'Anything else before we finish?',
    fallback: 'Nothing more',
  },
  purpose: {
    about: 'the job of one receptionist',
    ask: 'What is the main job of {who}?',
    again: "For {who}, I'd say: answer, find out what the caller needs, and pass it on. Is that it?",
    fallback: 'Answers, finds out what the caller needs and passes it on',
    needed: true,
  },
  call_kinds: {
    about:
      'which calls one receptionist takes, such as bookings, urgent calls or sales calls; not what it may tell people. Suggest them from the callers you know instead of asking openly',
    ask: 'Of those calls, which should {who} take?',
    again: 'Are there calls {who} should not take?',
    fallback: 'Every call that comes in',
    needed: true,
  },
  levels: {
    about:
      'whom one receptionist serves and so what they may hear: outside (public things only), inside (your own people) or both; keep any rule for when their own people ring, such as taking a message, in the value',
    ask: 'Is {who} only for people from outside, or should it also help your own people when they ring?',
    again: "I'd have {who} treat everybody as an outsider and share only public things. Is that all right?",
    fallback: 'Callers from outside, who hear public things only',
    choice: 'outside',
    needed: true,
  },
});

/** Items whose second question offers the default itself, so that a plain yes takes it. */
export const OFFERS_DEFAULT: ReadonlySet<ItemId> = new Set<ItemId>([
  'how_many',
  'people',
  'may_say',
  'hand_over',
  'booking',
  'hours',
  'time_zone',
  'unknown',
  'tone',
  'name',
  'voice',
  'purpose',
  'levels',
]);
