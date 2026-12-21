// The words an adapter choice is asked in: the piece's name and one line on what it is for. Without
// them a step read "Choose the outreach_check adapter" with "Adapter for outreach_check" as its only
// question, and the persona simulation (PANT-2702, f08, f11, f17) found most people could not tell
// what such a step was for or whether they needed it. A capability missing here keeps its id.

export interface ChoiceWords {
  /** What the piece is called, as a label: "Conversation model". */
  readonly name: string;
  /** One line on what it is for. */
  readonly purpose: string;
}

export const CHOICE_WORDS: Readonly<Record<string, ChoiceWords>> = Object.freeze({
  channel: { name: 'Phone line', purpose: 'How calls reach the receptionist.' },
  numbers: { name: 'Phone number provider', purpose: 'The carrier account that holds the phone number.' },
  voice_runtime: { name: 'Voice runtime', purpose: 'What hears callers and speaks for the receptionist.' },
  llm: {
    name: 'Conversation model',
    purpose: 'The AI model the receptionist thinks and talks with. Without one it cannot hold a conversation.',
  },
  memory: { name: 'Memory', purpose: 'Where the receptionist keeps what it learns about each caller.' },
  calendar: { name: 'Calendar', purpose: 'Lets the receptionist see when you are busy. It only reads it.' },
  booking: { name: 'Booking service', purpose: 'Lets the receptionist offer free times and book them.' },
  email: { name: 'Mail account', purpose: 'Lets the receptionist read and answer mail.' },
  translation: {
    name: 'Translation',
    purpose: 'Translates calls in another language for you, and the replies for the caller.',
  },
  embeddings: { name: 'Embeddings', purpose: 'How memory finds notes related to what a caller says.' },
  notes_source: {
    name: 'Meeting notes service',
    purpose: 'Compares recordings with the notes of a meeting notes service you already use.',
  },
  character: {
    name: 'Character',
    purpose: 'A name, voice and manner for the receptionist, made in another tool and imported here.',
  },
  outreach_check: {
    name: 'Sales outreach tool',
    purpose:
      'For people who run cold outreach campaigns: checks whether a contact is already in one before a reply is drafted.',
  },
  contacts_sink: {
    name: 'Contact book',
    purpose:
      'Where the people the receptionist meets are offered, after you approve them. Skip it to keep them in Cardea only.',
  },
  stt: { name: 'Speech to text', purpose: 'Turns what callers say into text.' },
  tts: { name: 'Text to speech', purpose: 'Speaks the receptionist’s replies.' },
});

/** The words for `capability`, or its id and no purpose. */
export function choiceWords(capability: string): ChoiceWords & { known: boolean } {
  const words = CHOICE_WORDS[capability];
  return words === undefined ? { name: capability, purpose: '', known: false } : { ...words, known: true };
}
