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
  channel: { name: 'Phone line', purpose: 'How calls reach Cardea.' },
  numbers: { name: 'Phone number provider', purpose: 'The company your phone number is with.' },
  voice_runtime: { name: 'Voice service', purpose: 'Listens to callers and speaks to them.' },
  llm: {
    name: 'Conversation model',
    purpose: 'The AI your assistant thinks and talks with. Without one it cannot hold a conversation.',
  },
  memory: { name: 'Memory', purpose: 'Where Cardea keeps what it learns about each caller.' },
  calendar: { name: 'Calendar', purpose: 'Shows when you are busy. It is only read, never changed.' },
  booking: { name: 'Booking service', purpose: 'Offers people free times and books them.' },
  email: { name: 'Mail account', purpose: 'Reads mail and drafts answers.' },
  translation: {
    name: 'Translation',
    purpose: 'Translates calls in another language for you, and the replies for the caller.',
  },
  embeddings: { name: 'Finding related notes', purpose: 'How memory finds notes that fit what a caller says.' },
  notes_source: {
    name: 'Meeting notes service',
    purpose: 'Compares recordings with the notes of a service you already use.',
  },
  meeting_transcript: {
    name: 'Transcripts of meeting services',
    purpose: 'Fetches what a meeting service wrote down itself, for a meeting your receptionist could not hear.',
  },
  character: {
    name: 'Face',
    purpose: 'A picture and a voice, made in another tool and brought in here.',
  },
  outreach_check: {
    name: 'Sales outreach tool',
    purpose:
      'For people who run cold outreach campaigns. It checks whether someone is already in one before a reply is drafted.',
  },
  send_approvals: {
    name: 'Approvals',
    purpose:
      'Human Review shows you what Cardea wants to send in your name, word for word, and it goes out only after you approve it there. Skip it to approve replies in Cardea as today.',
  },
  contacts_sink: {
    name: 'Contact book',
    purpose:
      'Adds the people who get in touch to your contacts, after you approve each one. Skip it to keep them in Cardea only.',
  },
  crm: {
    name: 'CRM',
    purpose:
      'A pipeline you already keep, such as GigRadar, suggests how much each booking is likely worth. Skip it to rate from Cardea’s own signals.',
  },
  contact_check: {
    name: 'Contact check',
    purpose:
      'Before a first message to somebody, asks a shared check such as GigRadar whether anybody may write to them. Skip it to write without asking.',
  },
  lookup: {
    name: 'Look-ups',
    purpose:
      'On the call screen, press Look up beside a company named in a meeting to read its homepage. Only the site name is sent.',
  },
  phone_agent: {
    name: 'Hosted voice agent',
    purpose:
      'A company such as Retell or Plivo answers one of your numbers with a voice agent Cardea writes the instructions for. Skip it to answer with Cardea’s own phone line.',
  },
  stt: { name: 'Speech to text', purpose: 'Turns what callers say into text.' },
  tts: { name: 'Text to speech', purpose: 'Speaks the replies.' },
});

/** The words for `capability`, or its id and no purpose. */
export function choiceWords(capability: string): ChoiceWords & { known: boolean } {
  const words = CHOICE_WORDS[capability];
  return words === undefined ? { name: capability, purpose: '', known: false } : { ...words, known: true };
}
