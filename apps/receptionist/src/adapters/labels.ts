// What every option of the setup wizard is called, in plain words (PANT-2740). The wizard, in the
// browser and at the terminal, shows each option by its label and one line on what it is for; the
// cost and speed come from `ADAPTER_NOTES` in stack.ts. The raw id stays the answer: it is what an
// answers file holds, what `cardea settings` stores, and what the browser shows under "Technical
// names" and the terminal on "?".
//
// The persona simulation (PANT-2702, f06, f09, f11, f27, f35) found that fourteen of thirty simulated
// operators stopped at options shown as `cloudflared`, `llm.google` or `memory.mcp`. Every adapter
// has an entry here (a test holds every registered one to it), and so does every choice of a wizard
// field whose values are not plain words.
//
// Plain data: nothing is imported, so the docs, the wizard and the persona simulation read one table.

/** An option as the operator reads it: a short label and one line on what it is for. */
export interface OptionWords {
  readonly label: string;
  readonly about?: string;
}

/** Every adapter by its id. */
export const ADAPTER_LABELS: Readonly<Record<string, OptionWords>> = Object.freeze({
  'secrets.local': {
    label: 'A protected file on this machine',
    about: 'Keys are kept in a file only you can read, in the Cardea folder.',
  },
  'memory.builtin': {
    label: 'Built-in memory',
    about: 'Kept in the receptionist’s own file on this machine. Nothing else to install.',
  },
  'memory.mcp': {
    label: 'A memory program you already run',
    about: 'Only if you already run a separate memory program on this machine and want Cardea to use it.',
  },
  'memory.mnemosyne': {
    label: 'Shared team memory (Mnemosyne)',
    about: 'Only if your team already runs Mnemosyne; each receptionist sees only what it is allowed to.',
  },
  'llm.google': {
    label: 'Google Gemini',
    about: 'A model hosted by Google. You need a key from Google AI Studio; setup asks for it.',
  },
  'llm.openai': {
    label: 'OpenAI (the models behind ChatGPT)',
    about: 'A model hosted by OpenAI. You need an OpenAI key; setup asks for it.',
  },
  'llm.anthropic': {
    label: 'Anthropic Claude',
    about: 'A model hosted by Anthropic. You need an Anthropic key; setup asks for it.',
  },
  'llm.openai-compatible': {
    label: 'A model on your own computer',
    about:
      'For people who already run one, for example with Ollama. Nothing leaves your machines, but a slow computer makes callers wait.',
  },
  'embeddings.google': {
    label: 'Google',
    about: 'Helps memory find related notes, using your Google key.',
  },
  'embeddings.openai': {
    label: 'OpenAI',
    about: 'Helps memory find related notes, using your OpenAI key.',
  },
  'embeddings.openai-compatible': {
    label: 'A model on your own computer or server',
    about: 'Helps memory find related notes without sending them anywhere, for example with Ollama.',
  },
  'stt.deepgram': {
    label: 'Deepgram listening',
    about:
      'Turns what callers say on a Plivo line into text with Deepgram, using your Deepgram key. Good at quick, accurate listening on phone audio.',
  },
  'stt.google': {
    label: 'Google listening',
    about: 'Turns what callers say on a Plivo line into text with Google, using the key of your Google model.',
  },
  'tts.openai': { label: 'OpenAI voice', about: 'Speaks the replies with an OpenAI voice, using your OpenAI key.' },
  'tts.xai': { label: 'xAI voice', about: 'Speaks the replies with an xAI voice such as Ara, using your xAI key.' },
  'tts.google': {
    label: 'Google Gemini voice',
    about: 'Speaks the replies with a Google voice, using your Google key.',
  },
  'tts.elevenlabs': {
    label: 'ElevenLabs voice',
    about:
      'Speaks the replies with an ElevenLabs voice of your account, cloned ones included, using your ElevenLabs key.',
  },
  'tts.deepgram': {
    label: 'Deepgram voice',
    about: 'Speaks the replies with a Deepgram Aura voice, using the same key as Deepgram listening.',
  },
  'tts.cartesia': {
    label: 'Cartesia voice',
    about: 'Speaks the replies with a Cartesia voice of your account, cloned ones included, using your Cartesia key.',
  },
  'tts.openai-compatible': {
    label: 'A speech server of your own',
    about:
      'Speaks the replies with any server that speaks the OpenAI audio API, for example Speaches on this computer.',
  },
  'numbers.twilio': {
    label: 'Twilio',
    about: 'A phone company account that holds your number. It also handles the speech on calls.',
  },
  'numbers.signalwire': { label: 'SignalWire', about: 'Search for a number or connect one in your SignalWire Space.' },
  'channel.phone-signalwire': {
    label: 'Phone line through SignalWire',
    about: 'Answers calls to your SignalWire number and asks you to press 1 to accept.',
  },
  'numbers.telnyx': { label: 'Telnyx', about: 'Search for a number or connect one in your Telnyx account.' },
  'channel.phone-telnyx': {
    label: 'Phone line through Telnyx',
    about: 'Answers calls to your Telnyx number and asks you to press 1 to accept.',
  },
  'numbers.bandwidth': {
    label: 'Bandwidth',
    about: 'Search for a number or connect one in your Bandwidth account. Bandwidth quotes number prices on request.',
  },
  'channel.phone-bandwidth': {
    label: 'Phone line through Bandwidth',
    about: 'Answers calls to your Bandwidth number and asks you to press 1 to accept.',
  },
  'numbers.sinch': {
    label: 'Sinch',
    about: 'A phone company account that holds your number. US prices are on request from Sinch.',
  },
  'channel.phone-sinch': {
    label: 'Phone line through Sinch',
    about: 'Answers calls to your Sinch number and asks you to press 1 to accept. Its audio streams are a preview.',
  },
  'numbers.plivo': {
    label: 'Plivo',
    about: 'A phone company account that holds your number; often a lower price per minute.',
  },
  'numbers.sip-trunk': {
    label: 'A SIP trunk company',
    about: 'Your number stays with the SIP trunk company; buy it in their portal.',
  },
  'channel.phone-sip': {
    label: 'Phone line through a SIP trunk',
    about: 'Answers calls that arrive over your SIP trunk on the LiveKit voice runtime, then puts them through.',
  },
  'channel.phone-twilio': {
    label: 'Phone line through Twilio',
    about: 'Answers calls to your Twilio number, talks with the caller, then puts them through or takes a message.',
  },
  'channel.phone-plivo': {
    label: 'Phone line through Plivo',
    about: 'Answers calls to your Plivo number, talks with the caller, then puts them through or takes a message.',
  },
  'voice_runtime.carrier_speech': {
    label: 'The phone company does the listening and speaking',
    about: 'Nothing extra to run on this machine. Works with a phone number.',
  },
  'voice_runtime.gemini_live': {
    label: 'Gemini Live listens and speaks on a Plivo line',
    about: 'Google hears the callers. Cardea checks every word before the caller hears it.',
  },
  'voice_runtime.xai_live': {
    label: 'xAI listens and speaks on a Plivo line',
    about: 'xAI hears the callers. Cardea checks every word before the caller hears it.',
  },
  'voice_runtime.livekit': {
    label: 'Voice in a browser on this machine',
    about: 'Talk to the receptionist in a browser to try it out. Runs a voice program on this machine.',
  },
  'room_sound.clips': {
    label: 'Background sound clips',
    about: 'Plays a short clip on repeat behind the receptionist’s voice on calls and in meetings.',
  },
  'translation.llm': {
    label: 'Translate with your conversation model',
    about: 'Uses the model you already chose; no other account. Off unless you choose it.',
  },
  'notes_source.circleback': {
    label: 'Circleback',
    about: 'A meeting notes service. Its notes are compared with the receptionist’s recordings.',
  },
  'outreach_check.instantly': {
    label: 'Instantly',
    about: 'Checks whether a contact is already in one of your Instantly campaigns before a reply is drafted.',
  },
  'outreach_check.heyreach': {
    label: 'HeyReach',
    about: 'Checks whether a contact is already in one of your HeyReach campaigns before a reply is drafted.',
  },
  'outreach_check.both': {
    label: 'Instantly and HeyReach',
    about: 'Checks both before a reply is drafted.',
  },
  'send_approvals.human_review': {
    label: 'Human Review',
    about:
      'Shows you what it would send in your name, word for word, and sends it only once you approve that exact text.',
  },
  'contacts_sink.none': {
    label: 'Keep contacts in Cardea only',
    about:
      'Offers the people it meets to no contact book. Each contact’s level, the basic lists and handovers stay here.',
  },
  'contacts_sink.gigradar': {
    label: 'Rolodex with GigRadar',
    about: 'Offers people to Rolodex and records approved meeting opportunities in GigRadar.',
  },
  'contacts_sink.rolodex': {
    label: 'Rolodex',
    about:
      'Offers each person to your Rolodex for review, directly or through Pantheon. Nothing is added until you accept it there.',
  },
  'crm.none': {
    label: 'No CRM',
    about: 'Rates bookings and mail threads from Cardea’s own signals only.',
  },
  'crm.gigradar': {
    label: 'GigRadar',
    about: 'Asks GigRadar for a suggested rating per booker. It moves the rating by at most your cap.',
  },
  'contact_check.none': {
    label: 'No shared contact check',
    about: 'Writes first messages without asking anybody else.',
  },
  'contact_check.gigradar': {
    label: 'GigRadar',
    about: 'Asks GigRadar before every first message. Hold waits, taken is never written to, no answer waits.',
  },
  'lookup.homepage': {
    label: 'Company homepage',
    about: 'On your press, quotes the homepage of a company named in a meeting. Only the site name leaves Cardea.',
  },
  'lookup.none': {
    label: 'No look-ups',
    about: 'The call screen looks nothing up.',
  },
  'phone_agent.retell': {
    label: 'Retell voice agent',
    about:
      'Retell answers a number you already have there, with instructions Cardea writes from your public facts. Retell records and keeps the call.',
  },
  'phone_agent.plivo': {
    label: 'Plivo voice agent',
    about:
      'Plivo answers a number you already have there with its own voice agent, with instructions Cardea writes from your public facts. Plivo keeps the call. Needs a main Plivo account in its US region.',
  },
  'calendar.ics-feed': {
    label: 'Private calendar link',
    about:
      'A private link to your calendar that most calendar apps can give you, Google Calendar too (its secret address in iCal format). Read only; no sign-up.',
  },
  'calendar.calcom': { label: 'Cal.com', about: 'Reads your Cal.com bookings with a key from Cal.com. Read only.' },
  'calendar.caldav': {
    label: 'Calendar account with a password',
    about: 'For calendars such as Fastmail or Nextcloud: your user name and an app password. Read only.',
  },
  'calendar.google': {
    label: 'Google Calendar, advanced',
    about:
      'For people who already use Google Cloud: you create a client there first. Using Google Calendar without that? Choose Private calendar link. Read only.',
  },
  'calendar.calendly': {
    label: 'Calendly',
    about: 'Reads your Calendly bookings with a token from Calendly. Read only.',
  },
  'booking.calcom': { label: 'Cal.com', about: 'Offers your free times on Cal.com and books them.' },
  'booking.calendly': { label: 'Calendly', about: 'Offers your free times on Calendly and books them.' },
  'booking.google': {
    label: 'Google Calendar, advanced',
    about:
      'Books meetings on a calendar of its own in your Google account, sends the invitations and adds a Meet link. Needs a client you create in Google Cloud first; Cal.com and Calendly need none.',
  },
  'channel.meet-browser': {
    label: 'Meetings by link, from this machine',
    about: 'Joins Zoom, Google Meet or Teams meetings by their link, from a browser on this machine.',
  },
  'channel.meet-hosted': {
    label: 'Meetings by link, through a paid service',
    about: 'Joins Zoom, Google Meet, Teams or Webex meetings by their link, through a paid service.',
  },
  'meeting_transcript.google-meet': {
    label: "Google Meet's own transcript",
    about: 'Reads what Google Meet wrote down, after a meeting your receptionist could not hear.',
  },
  'channel.slack': { label: 'Slack', about: 'Answers Slack direct messages.' },
  'channel.imap': { label: 'IMAP', about: 'Reads mail and leaves replies in Drafts for you to send.' },
  'channel.gmail': { label: 'Gmail', about: 'Reads mail and prepares replies for you to check.' },
  'channel.telegram': { label: 'Telegram', about: 'Answers Telegram direct messages.' },
  'channel.discord': { label: 'Discord', about: 'Answers Discord direct messages.' },
  'channel.a2a': {
    label: 'Other AI agents',
    about: 'Lets another AI agent leave a message, with a token you give it.',
  },
  'host.ovh-us': { label: 'OVH (United States)', about: 'A US server billed monthly after your approval.' },
  'host.hetzner': { label: 'Hetzner', about: 'Rent a cloud server after approval at the terminal.' },
  'host.ionos': { label: 'IONOS', about: 'An IONOS Cloud server billed by the hour after your approval.' },
  'host.vultr': {
    label: 'Vultr',
    about: 'A Vultr cloud server billed by the hour, up to its monthly price, after your approval.',
  },
  'host.digitalocean': {
    label: 'DigitalOcean',
    about: 'A DigitalOcean Droplet billed by the hour, up to its monthly price, after your approval.',
  },
  'storage.local': {
    label: 'This machine',
    about: 'Backups, exports and recordings stay in the Cardea folder here.',
  },
  'storage.folder': {
    label: 'Another folder or disk',
    about: 'Backups, exports and recordings are copied to a folder or disk you name.',
  },
  'storage.restic': {
    label: 'Encrypted off-site backups',
    about:
      'Backups and recordings are encrypted and sent every night with restic: to Google Cloud Storage, another bucket, Google Drive or a server.',
  },
  'character.local': { label: 'A face folder', about: 'A face you made, from a folder on this machine.' },
  'character.flayr': { label: 'Flayr', about: 'A face you made in Flayr, copied from your Flayr account.' },
});

/** What a connection is called on the Settings screen, and what it is for, in the order they matter to an operator. */
export interface ConnectionWords {
  readonly label: string;
  readonly about: string;
  /**
   * Shown first; the others are one step further, under "More connections". What sets Cardea apart (its memory, where
   * it runs) is never only there (PANT-3534).
   */
  readonly main?: boolean;
}

/** Every capability by its id, as a connection an operator sets up (PANT-3424). */
export const CONNECTION_LABELS: Readonly<Record<string, ConnectionWords>> = Object.freeze({
  channel: {
    label: 'Phone line and messages',
    about: 'Where people reach it: a phone number, email or chat.',
    main: true,
  },
  booking: { label: 'Booking calendar', about: 'Offers your free times and books meetings.', main: true },
  calendar: {
    label: 'Meeting invitations',
    about: 'Reads the invitations it is sent, so it can join meetings.',
    main: true,
  },
  llm: { label: 'AI model', about: 'What it thinks and answers with.', main: true },
  tts: { label: 'Voice', about: 'How it sounds.', main: true },
  character: { label: 'Face', about: 'How it looks on a meeting camera and in the app.', main: true },
  email: { label: 'Sending email', about: 'Sends confirmations and booking links.', main: true },
  contacts_sink: { label: 'Contact book', about: 'Where the people it met go, once you approve them.', main: true },
  notes_source: { label: 'Meeting notes', about: 'Brings in notes another note-taker wrote.', main: true },
  meeting_transcript: {
    label: 'Transcripts of meeting services',
    about: 'Fetches what a meeting service wrote down itself, after the meeting.',
  },
  numbers: { label: 'Phone number provider', about: 'Where new numbers are bought and looked after.' },
  stt: { label: 'Listening', about: 'Turns what people say into text.' },
  voice_runtime: { label: 'Voice line', about: 'Carries a spoken conversation both ways.' },
  translation: { label: 'Translation', about: 'Shows a conversation in your language.' },
  room_sound: { label: 'Background sound', about: 'A quiet room sound behind its voice.' },
  memory: { label: 'Memory', about: 'What it remembers about people.', main: true },
  embeddings: { label: 'Finding related notes', about: 'Helps memory find what is related.' },
  lookup: { label: 'Look-ups', about: 'Reads the homepage of a company named in a meeting, when you ask.' },
  phone_agent: {
    label: 'Hosted voice agent',
    about: 'Another company answers a number for you, and Cardea keeps the call, the message and the follow-up.',
  },
  crm: { label: 'CRM', about: 'Suggests how much a booking is likely worth, from a pipeline you keep.' },
  contact_check: { label: 'Contact check', about: 'Asks one shared check before a first message to somebody.' },
  outreach_check: { label: 'Known sellers', about: 'Tells it who has written to you before.' },
  send_approvals: { label: 'Send approvals', about: 'Where you approve what it sends in your name.' },
  storage: { label: 'Backups', about: 'Where recordings and backups are kept.' },
  host: { label: 'Where it runs', about: 'The machine or server Cardea runs on.', main: true },
  secrets: { label: 'Key store', about: 'Where your keys are kept.' },
});

/** "No adapter": the piece is left out. */
export const NO_ADAPTER_WORDS: OptionWords = Object.freeze({
  label: 'None',
  about: 'Leave it out. You can add one later in settings.',
});

/**
 * The choices of the wizard's own fields and of adapters' own fields whose values are not plain
 * words, by the field's key in the answers (`where.place`, `numbers.twilio.number_choice`).
 */
export const FIELD_OPTION_LABELS: Readonly<Record<string, Readonly<Record<string, OptionWords>>>> = Object.freeze({
  // How the receptionist sounds (PANT-3007): the wizard's one question about it.
  'persona.sound': {
    casual: {
      label: 'Casual and human',
      about: 'Talks like a person at a front desk and says a small "uh" or "so" now and then on calls.',
    },
    polished: { label: 'Polished', about: 'Friendly and clear, with no fillers.' },
    brief: { label: 'Brief', about: 'No fillers, short answers and very little small talk.' },
  },
  type: {
    'incoming-calls': {
      label: 'Take messages and put chosen callers through',
      about: 'Puts callers who fit your rules through to you. Takes messages for everyone else.',
    },
    full: {
      label: 'Screen my calls',
      about: 'Can also answer callers’ questions from your public knowledge when you turn that on.',
    },
    'internal-call-centre': {
      label: 'Answer for a team',
      about: 'Answers from the records your team already keeps.',
    },
    'cautious-screener': {
      label: 'Screen suspected scams',
      about: 'Takes what the desk suspects, asks one careful question and waits for your own check.',
    },
  },
  'where.place': {
    'this-machine': {
      label: 'This machine',
      about: 'It runs here, as now.',
    },
    'rent-server': {
      label: 'Rent a server for me',
      about: 'You see the monthly price first, and approve it at the terminal.',
    },
    'own-server': {
      label: 'A server of yours',
      about: 'One you already log in to from here. You approve the move at the terminal.',
    },
  },
  'where.region': {
    'US-EAST-VA': { label: 'Virginia', about: 'Eastern United States.' },
    'US-WEST-OR': { label: 'Oregon', about: 'Western United States.' },
  },
  'where.service': {
    systemd: {
      label: 'Start it directly (recommended)',
      about: 'Cardea runs straight on this machine and starts with it. Nothing else to install.',
    },
    podman: {
      label: 'Start it in a container',
      about: 'Cardea runs sealed off in its own container. Only if you already use Podman.',
    },
  },
  'operator_address.provider': {
    none: { label: 'This computer only', about: 'Keep access local.' },
    tailscale: { label: 'Tailscale', about: 'Connect through your private network.' },
    own_url: { label: 'My own private address', about: 'Use an HTTPS address on your network.' },
  },
  'where.models': {
    hosted: {
      label: 'Online, from an AI company (recommended)',
      about: 'Fast enough for calls. You need a key from the company. Each call costs a little.',
    },
    local: {
      label: 'On your own computer or server',
      about: 'For example Ollama. Nothing per call, but a slow computer makes callers wait.',
    },
  },
  'public_address.provider': {
    cloudflared: {
      label: 'A free temporary link (recommended)',
      about: 'Through Cloudflare. No account and nothing to set up; the link changes each time Cardea starts.',
    },
    tailscale: {
      label: 'A free fixed address',
      about: 'Through Tailscale. Needs a free account once; the address stays the same at every start.',
    },
    own_url: {
      label: 'Your own web address',
      about: 'An address of yours that already leads to this machine. Whoever runs your network can tell you.',
    },
  },
  'phone.buy': {
    named: { label: 'Only the number named', about: 'Nothing is bought unless the number is named.' },
    first_match: { label: 'The first number found', about: 'A script buys the first number its search finds.' },
  },
  'reach.carrier': {
    // Deepgram named for what it is (PANT-2746, f22).
    sinch: {
      label: 'Sinch',
      about:
        'Uses Deepgram for speech. Prices are on request, and its call audio streams are in preview: if one drops, the call ends.',
    },
    signalwire: {
      label: 'SignalWire',
      about: 'Uses Deepgram for speech. Ask SignalWire for vetting before forwarding.',
    },
    telnyx: {
      label: 'Telnyx',
      about: 'Uses Deepgram for speech. Each forwarded call costs $0.10; pass its identity check first.',
    },
    bandwidth: {
      label: 'Bandwidth',
      about: 'Uses Deepgram for speech. Bandwidth quotes its number prices on request; streaming is $0.004 a minute.',
    },
    plivo: {
      label: 'Plivo',
      about:
        'Often a lower price per minute and can share one number; also needs a key from Deepgram, a speech service.',
    },
    twilio: { label: 'Twilio', about: 'One account for the calls and the speech; nothing else to connect.' },
    'sip-trunk': {
      label: 'A SIP trunk (Commio, Flowroute, DIDWW, voip.ms, Plivo Zentrunk)',
      about:
        'Calls arrive over SIP on the LiveKit voice runtime; this machine must be reachable from the trunk company.',
    },
  },
  'meetings.hearing': {
    captions: {
      label: 'Meet captions (recommended)',
      about: 'Use the text from Meet without an extra transcription charge.',
    },
    'stt.google': {
      label: 'Google listening',
      about: 'Copy the Google model key and send participant audio to Google for paid transcription.',
    },
    voice_runtime: {
      label: 'Configured voice runtime',
      about: 'Use the voice provider and its rates for meeting audio.',
    },
  },
  'meetings.select': {
    attendee: {
      label: 'Only events that invite the receptionist (recommended)',
      about: 'You name its address next. Every other event is dropped unread.',
    },
    every_event: {
      label: 'Every event you made or accepted',
      about:
        'Every event its account made or accepted, or that somebody on your list of trusted organisers made. An event a stranger puts there is left alone. For notes in your own meetings, use "Take notes in my meetings" on the Meetings page.',
    },
  },
  'accounts.min_assurance': {
    carrier_attested: {
      label: 'The phone company vouches for the number',
      about: 'Vouches for the calling number, not for who holds the phone.',
    },
    verified: { label: 'The caller is verified', about: 'Only callers who proved who they are.' },
  },
  'answers.sources': {
    faq: { label: 'Questions and answers', about: 'What people often ask, such as your opening hours.' },
    offer: { label: 'What you offer', about: 'Your services and products, as you wrote them.' },
    info: { label: 'General information', about: 'Anything else you made public, such as your address.' },
  },
  'room_sound.choice': {
    none: { label: 'No sound', about: 'The background stays silent.' },
    fan: { label: 'Soft fan', about: 'The air of a room and a fan turning in it.' },
    home: { label: 'Soft home', about: 'A quiet house, and now and then a dull sound in another room.' },
    office: { label: 'Soft office', about: 'A few people far off, and hands on keyboards.' },
    coffee_shop: { label: 'Soft coffee shop', about: 'The murmur of many people, and a cup now and then.' },
    own: { label: 'Your own sound', about: 'One you added or recorded yourself.' },
    random: { label: 'Pick at random', about: 'A different one of these for each call or meeting.' },
  },
  'character.mode': {
    none: { label: 'No face', about: 'Meetings show a plain default picture with its name. You can add one later.' },
    default: { label: 'Cardea’s plain face', about: 'The simple face that comes with Cardea.' },
    folder: { label: 'A face folder', about: 'A face you made, from a folder on this machine.' },
  },
  stack: {
    recommended: { label: 'The recommended set' },
    custom: { label: 'Choose each piece' },
  },
  'numbers.twilio.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about: 'Search numbers in your country and buy the one you pick; the phone company charges it monthly.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'channel.phone-signalwire.codec': {
    'PCMU@8000h': { label: 'Standard phone audio (PCMU, 8 kHz)' },
    'L16@16000h': { label: 'Linear audio (L16, 16 kHz)' },
  },
  'channel.phone-telnyx.codec': {
    'PCMU@8000h': { label: 'Standard phone audio (PCMU, 8 kHz)' },
  },
  'channel.phone-bandwidth.codec': {
    'PCMU@8000h': { label: 'Standard phone audio (PCMU, 8 kHz)' },
  },
  'numbers.bandwidth.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about: 'Search US numbers by area code and order the one you pick; Bandwidth quotes its price on request.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'numbers.telnyx.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about: 'Search numbers in your country and buy the one you pick; the phone company charges it monthly.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'channel.phone-sip.carrier': {
    commio: { label: 'Commio' },
    flowroute: { label: 'Flowroute' },
    didww: { label: 'DIDWW' },
    voipms: { label: 'voip.ms' },
    'plivo-zentrunk': { label: 'Plivo Zentrunk' },
    other: { label: 'Another SIP trunk company' },
  },
  'channel.phone-sip.transport': {
    udp: { label: 'UDP (most trunks)' },
    tcp: { label: 'TCP' },
    tls: { label: 'TLS' },
  },
  'channel.phone-sip.forward_mode': {
    bridge: {
      label: 'Call the person and join the two calls (recommended)',
      about: 'Works with any trunk that makes calls out.',
    },
    refer: { label: 'Hand the call back to the trunk company', about: 'Only for trunks that accept a SIP REFER.' },
  },
  'numbers.signalwire.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about: 'Search numbers in your country and buy the one you pick; the phone company charges it monthly.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'numbers.sinch.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about:
        'Search numbers in your country and buy the one you pick; Sinch charges it monthly at the price it quotes.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'numbers.plivo.number_choice': {
    search_and_buy: {
      label: 'Buy a new number',
      about: 'Search numbers in your country and buy the one you pick; the phone company charges it monthly.',
    },
    use_existing: { label: 'Use a number the account already has' },
    skip: { label: 'No number for now', about: 'The terminal and browser voice still work.' },
  },
  'voice_runtime.carrier_speech.greetingMode': {
    welcome: { label: 'Greet the caller right away' },
    silent: { label: 'Wait for the caller to speak first' },
  },
  'booking.calendly.plan': {
    free: { label: 'Free plan', about: 'A daily limit on bookings.' },
    paid: { label: 'Paid plan', about: 'A higher daily limit.' },
  },
  'memory.mcp.server': {
    bundled: {
      label: 'The one that comes with Cardea (recommended)',
      about: 'Nothing to install or arrange.',
    },
    custom: { label: 'Your own memory program', about: 'Give the command that starts it next.' },
  },
  // Each choice says where the audio goes (PANT-3460).
  'voice_runtime.livekit.stt_provider': {
    openai: { label: 'OpenAI', about: 'OpenAI receives the audio. Uses your OpenAI key.' },
    'openai-compatible': {
      label: 'Your own speech server',
      about: 'The audio stays on your own computer or server.',
    },
  },
});

/** The answer that opens a free-text model name, as a model choice shows it. */
export const OTHER_MODEL_WORDS: OptionWords = Object.freeze({
  label: 'Another model',
  about: 'Type its name on the next screen.',
});

/**
 * Fields whose choices are names a provider gives its models and voices (`gemini-3.5-flash`, `alloy`):
 * shown as the provider writes them, since that is how the operator finds them in its documents.
 */
export const PROVIDER_NAMED_FIELD = /^(llm|embeddings|tts)\.[^.]+\.(model|voice)$|^voice_runtime\.livekit\.tts_voice$/;
