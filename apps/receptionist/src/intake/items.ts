// What the setup interview asks about (S16-09, D105): the checklist, its order, the question for each
// item and the default offered when somebody is unsure. All fixed text in code. The model words its own
// questions; these are said when it has none, or when it asks for something already answered.

/** Items about the whole company, in the order they are asked. */
export const COMPANY_ITEMS = [
  'business',
  'callers',
  'how_many',
  'people',
  'may_say',
  'never_say',
  'hand_over',
  'booking',
  'hours',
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
}

export const ITEMS: Readonly<Record<ItemId, ItemText>> = Object.freeze({
  business: {
    about: 'what the company or person does',
    ask: 'To start with, what does your company do?',
    again: 'In a sentence or two, how would you describe your work to somebody new?',
    fallback: 'Not described yet',
    needed: true,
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
    about: 'what a receptionist may freely tell a caller',
    ask: 'What can a receptionist happily tell anybody who calls?',
    again: "I'd keep it to what is already on your website. Does that work?",
    fallback: 'Only what is already public, such as on the website',
  },
  never_say: {
    about: 'what must never be said to a caller',
    ask: 'Is there anything a receptionist must never talk about?',
    again: "I'd keep prices, private details and other customers off limits. Would you add anything?",
    fallback: 'Private details, internal matters and other customers',
  },
  hand_over: {
    about: 'what always goes to a person, and to whom',
    ask: 'Which calls should always go to a person, and who takes them?',
    again: "I'd pass on complaints and anything urgent, and take a message for the rest. Sound right?",
    fallback: 'Complaints and urgent calls go to a person; a message is taken for the rest',
  },
  booking: {
    about: 'whether it books appointments: off, hold (a person confirms each) or book (straight in)',
    ask: 'Should it book appointments for you, or just take the request?',
    again: "I'd let it hold a time and have you confirm each one. Shall we start like that?",
    fallback: 'It holds a time and a person confirms it',
    choice: 'hold',
  },
  hours: {
    about: 'working hours, days off and the time zone',
    ask: 'What are your working hours, and in which time zone?',
    again: "I'd go with Monday to Friday, nine to five. Is that close?",
    fallback: 'Monday to Friday, nine to five, local time',
  },
  unknown: {
    about: 'what it does when it does not know the answer',
    ask: "What should it do when it doesn't know the answer?",
    again: "I'd have it say so and take a message. Is that all right?",
    fallback: 'It says it does not know and takes a message',
  },
  tone: {
    about: 'how it sounds: casual, polished or brief',
    ask: 'How should it sound: relaxed, polished, or short and to the point?',
    again: "I'd make it relaxed and friendly. Good with you?",
    fallback: 'Relaxed and friendly',
    choice: 'casual',
  },
  name: {
    about: 'the name it goes by',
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
    about: 'the kinds of call one receptionist takes',
    ask: 'What kinds of call should {who} take?',
    again: 'For {who}, should it take every call, or only some?',
    fallback: 'Every call that comes in',
    needed: true,
  },
  levels: {
    about:
      'whom one receptionist serves and so what they may hear: outside (public things only), inside (your own people) or both',
    ask: 'Is {who} for people outside the company, for your own people, or both?',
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
  'unknown',
  'tone',
  'name',
  'voice',
  'purpose',
  'levels',
]);
