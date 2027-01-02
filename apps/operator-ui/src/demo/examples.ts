// The demo's example business (PANT-3734): what the screens read for Example Studio, typed by each operation's own
// output, so a changed operation fails the typecheck here. Everything is invented: example.com addresses and
// +1 303 555 01xx numbers, no real person or company. Outside text goes in `untrusted`, as the service sends it.
import type {
  BookingRow,
  CallRecord,
  CallSummary,
  KnowledgeFact,
  MeetingRecord,
  OperationInput,
  OperationName,
  OperationOutput,
  PersonRow,
  Untrusted,
  UntrustedText,
} from '../api/operations';

/** What every change in the demo answers: the change needs a real install. */
export const NEEDS_INSTALL = 'Not in the demo: this needs Cardea installed.';

export const EXAMPLE_SLUG = 'example-studio';
export const EXAMPLE_BRAND = 'Example Studio';

export interface ExampleContext {
  now: () => number;
  /** The business the receptionist answers for, as the visitor named it. */
  brand(slug: string): string;
}

export type ExampleAnswer<N extends OperationName> = { data: OperationOutput<N>; untrusted?: Untrusted };

export type Examples = {
  [N in OperationName]?: (input: OperationInput<N>, context: ExampleContext) => ExampleAnswer<N>;
};

export const text = (words: string, source: UntrustedText['source'] = 'assistant'): UntrustedText => ({
  text: words,
  source,
  truncated: false,
});

const minutesFrom = (context: ExampleContext, minutes: number) =>
  new Date(context.now() + minutes * 60_000).toISOString();

/** A whole hour `hours` from now, so the times read like a calendar. */
const onTheHour = (context: ExampleContext, hours: number) => {
  const at = new Date(context.now() + hours * 3_600_000);
  at.setMinutes(0, 0, 0);
  return at.toISOString();
};

export function exampleCalls(now: () => number): { calls: CallSummary[]; untrusted: Untrusted } {
  const ago = (minutes: number) => new Date(now() - minutes * 60_000).toISOString();
  const call = (id: string, startedMinutesAgo: number, outcome: CallSummary['outcome'], message: string | null) => ({
    id,
    started_at: ago(startedMinutesAgo),
    ended_at: ago(startedMinutesAgo - 3),
    channel_id: 'demo',
    runtime_id: 'demo',
    model_id: 'demo',
    outcome,
    message_id: message,
    recording_state: 'off' as const,
    recording_mode: 'transcript_only' as const,
    has_audio: false,
    path: 'phone' as const,
    meeting_id: null,
    leave_reason: null,
    vouched_by: null,
    number_check: 'verified' as const,
    number_withheld: false,
    line_id: 'ln_example',
    missed: null,
  });
  return {
    calls: [
      call(
        'demo-call-1',
        42,
        { kind: 'message_taken', messageId: 'demo-message-1', why: 'new enquiry' },
        'demo-message-1',
      ),
      call('demo-call-2', 190, { kind: 'forwarded', targetId: 'owner', mode: 'cold', reached: 'yes' }, null),
      call('demo-call-3', 1500, { kind: 'ended', why: 'sales call declined' }, null),
    ],
    untrusted: {
      'calls[0].caller_name': text('Sam Example', 'party'),
      'calls[0].about': text('Wants a quote for a new website and logo; free after 3 pm on weekdays.', 'summary'),
      'calls[2].about': text('Offered advertising; it said no, politely.', 'summary'),
    },
  };
}

/** The recorded call the past meeting was held in: its notes and transcript. */
const MEETING_CALL = 'demo-call-meeting';
const MEETING_HELD = 'demo-meeting-1';

const TRANSCRIPTS: Record<string, { role: 'party' | 'assistant'; text: string }[]> = {
  'demo-call-1': [
    { role: 'assistant', text: 'Hello, Example Studio, how can I help?' },
    { role: 'party', text: 'Hi, this is Sam. I would like a quote for a new website and a logo.' },
    { role: 'assistant', text: 'I can take your details so someone gets back to you. When is a good time?' },
    { role: 'party', text: 'Any weekday after 3 pm, on +1 303 555 0100.' },
    { role: 'assistant', text: 'Thank you, Sam. I will pass that on.' },
  ],
  'demo-call-2': [
    { role: 'assistant', text: 'Hello, Example Studio, how can I help?' },
    { role: 'party', text: 'Hi, I am calling about the brochure proofs, we spoke last week.' },
    { role: 'assistant', text: 'Thanks, I will put you through now.' },
  ],
  'demo-call-3': [
    { role: 'assistant', text: 'Hello, Example Studio, how can I help?' },
    { role: 'party', text: 'I would like to offer you a great deal on advertising.' },
    { role: 'assistant', text: 'Thank you, but we are not looking for that. Goodbye.' },
  ],
  [MEETING_CALL]: [
    { role: 'party', text: 'Thanks for joining. We want the shop pages ready before the spring sale.' },
    { role: 'assistant', text: 'Noted. Should Example Studio send a first draft by Friday?' },
    { role: 'party', text: 'Friday works. Please include the new photos.' },
  ],
};

export const exampleLines = (id: string) => TRANSCRIPTS[id] ?? [];

function callRecord(context: ExampleContext, id: string): ExampleAnswer<'calls.show'> {
  const { calls, untrusted } = exampleCalls(context.now);
  const index = calls.findIndex((call) => call.id === id);
  const found = calls[index];
  const base: CallSummary = found ?? {
    ...(calls[0] as CallSummary),
    id: MEETING_CALL,
    started_at: minutesFrom(context, -26 * 60),
    ended_at: minutesFrom(context, -25 * 60),
    outcome: { kind: 'ended', why: 'meeting ended' },
    message_id: null,
    path: 'meeting',
    meeting_id: MEETING_HELD,
    leave_reason: 'meeting ended',
    number_check: null,
    number_withheld: null,
    line_id: null,
  };
  const turns = TRANSCRIPTS[base.id] ?? [];
  const call: CallRecord = {
    ...base,
    rules_hash: 'demo',
    counters: {},
    transcript_stopped_at_turn: null,
    audio_recording_id: null,
    more_audio_recording_ids: [],
    audio_lead_ms: null,
    gaps: [],
    memory: null,
    sensitive_withheld: false,
    summary: null,
    transcript: turns.map((turn, idx) => ({ idx, role: turn.role, at_ms: idx * 6000 })),
  };
  const words: Untrusted = {};
  for (const [path, value] of Object.entries(untrusted))
    if (path.startsWith(`calls[${index}].`)) words[path.replace(`calls[${index}].`, 'call.')] = value;
  const summary = found
    ? untrusted[`calls[${index}].about`]
    : text('Planning call for the spring shop pages.', 'summary');
  if (summary) words['call.summary'] = summary;
  turns.forEach((turn, idx) => {
    words[`call.transcript[${idx}].text`] = text(turn.text, turn.role === 'party' ? 'party' : 'assistant');
  });
  return { data: { call }, untrusted: words };
}

function meetings(context: ExampleContext): { rows: MeetingRecord[]; untrusted: Untrusted } {
  const meeting = (
    id: string,
    startsIn: number,
    state: MeetingRecord['state'],
    callId: string | null,
    reason: string | null,
  ): MeetingRecord => ({
    id,
    origin: 'invitation',
    starts_at: minutesFrom(context, startsIn),
    ends_at: minutesFrom(context, startsIn + 30),
    state,
    reason,
    platform: 'google_meet',
    way_in: 'link',
    joiner: state === 'ended' ? 'demo' : null,
    link: null,
    number: null,
    call_id: callId,
    history: [{ state, reason, at: minutesFrom(context, Math.min(startsIn, 0) - 60) }],
  });
  const rows = [
    meeting('demo-meeting-2', 90, 'scheduled', null, null),
    meeting(MEETING_HELD, -26 * 60, 'ended', MEETING_CALL, null),
    meeting('demo-meeting-3', 26 * 60, 'held', null, 'unknown organiser'),
  ];
  const words: Untrusted = {
    'meetings[0].title': text('Logo review', 'party'),
    'meetings[0].organiser': text('Jordan Sample', 'party'),
    'meetings[1].title': text('Spring shop pages kickoff', 'party'),
    'meetings[1].organiser': text('Riley Test', 'party'),
    'meetings[2].title': text('Partnership idea', 'party'),
    'meetings[2].organiser': text('Casey Demo', 'party'),
  };
  return { rows, untrusted: words };
}

function bookings(context: ExampleContext): { rows: BookingRow[]; untrusted: Untrusted } {
  const booking = (id: string, hours: number, state: BookingRow['state']): BookingRow => ({
    id,
    event_type_id: 'intro-call',
    slot_start: onTheHour(context, hours),
    slot_end: onTheHour(context, hours + 0.5),
    state,
    provider_booking_id: state === 'booked' ? `${id}-calendar` : null,
    attendee_time_zone: 'America/New_York',
    created_at: minutesFrom(context, -120),
    updated_at: minutesFrom(context, -60),
    origin: 'caller',
  });
  const rows = [
    booking('demo-booking-1', 20, 'requested'),
    booking('demo-booking-2', 28, 'booked'),
    booking('demo-booking-3', 52, 'booked'),
  ];
  const guests = [
    ['Sam Example', 'sam@example.com', 'A quote for a new website and logo.'],
    ['Morgan Sample', 'morgan@example.com', 'Brochure proofs, second round.'],
    ['Taylor Placeholder', 'taylor@example.com', 'Photos for the spring shop pages.'],
  ] as const;
  const words: Untrusted = {};
  guests.forEach(([name, email, note], i) => {
    words[`bookings[${i}].attendee_name`] = text(name, 'party');
    words[`bookings[${i}].attendee_email`] = text(email, 'party');
    words[`bookings[${i}].note`] = text(note, 'party');
  });
  return { rows, untrusted: words };
}

const PEOPLE = [
  { name: 'Sam Example', phone: '+1 303 555 0100', email: 'sam@example.com', minutes: 42, conversations: 2 },
  { name: 'Morgan Sample', phone: '+1 303 555 0123', email: 'morgan@example.com', minutes: 190, conversations: 3 },
  { name: 'Alex Placeholder', phone: '+1 303 555 0199', email: null, minutes: 2900, conversations: 1 },
] as const;

const FACTS: { group: KnowledgeFact['group']; title: string; body: string }[] = [
  { group: 'company', title: 'What we do', body: 'Example Studio designs websites, logos and print for small shops.' },
  { group: 'contact', title: 'Opening hours', body: 'Monday to Friday, 9 am to 5 pm.' },
  { group: 'prices', title: 'Quotes', body: 'Every project gets a written quote after a short call.' },
  { group: 'services', title: 'Turnaround', body: 'A first draft usually takes one to two weeks.' },
];

const ASSISTANTS = [
  { slug: 'robin', name: 'Robin', tone: 'Warm and brief' },
  { slug: 'sky', name: 'Sky', tone: 'Calm and thorough' },
] as const;

export const EXAMPLES: Examples = {
  'update.pending': () => ({ data: { pending: false } }),
  'status.get': () => ({ data: {} }),
  'settings.install.show': () => ({ data: { public_base_url: null } }),
  'approvals.list': (_input, context) => ({
    data: {
      approvals: [
        {
          id: 'demo-approval-1',
          summary: 'Let Robin answer the phone on its own after 6 pm',
          surface: 'ui',
          expires_at: minutesFrom(context, 50),
          operation: 'settings.set',
          receptionist_slug: EXAMPLE_SLUG,
          outdated: null,
          asked_by: 'ui',
        },
      ],
    },
  }),
  'approvals.ran_out': () => ({ data: { approvals: [] } }),
  'value.suggestions.list': () => ({ data: { confirm: 'every', suggestions: [], counts: [] } }),
  'value.ratings.list': () => ({ data: { ratings: [] } }),
  'calls.live.list': () => ({ data: { sessions: [] } }),
  'calls.show': (input, context) => callRecord(context, input.id),
  'calls.notes': (input) =>
    input.id === MEETING_CALL
      ? {
          data: {
            state: 'written',
            summary: null,
            decisions: [{}],
            actions: [
              { index: 0, owner: 'operator', kind: 'agreed', from: 'cardea', due: null, done: false, done_at: null },
              { index: 1, owner: 'caller', kind: 'request', from: 'cardea', due: null, done: true, done_at: null },
            ],
            topics: [{ points: [{}, {}] }],
          },
          untrusted: {
            summary: text('Planned the spring shop pages: a first draft by Friday, with the new photos.', 'summary'),
            'decisions[0].text': text('The shop pages launch before the spring sale.', 'summary'),
            'actions[0].text': text('Send a first draft of the shop pages by Friday.', 'summary'),
            'actions[1].text': text('Share the new product photos.', 'summary'),
            'topics[0].title': text('Spring shop pages', 'summary'),
            'topics[0].points[0].text': text('Three product pages and a sale banner.', 'summary'),
            'topics[0].points[1].text': text('New photos come from the client.', 'summary'),
          },
        }
      : { data: { state: 'unavailable' } },
  'meetings.list': (_input, context) => {
    const { rows, untrusted } = meetings(context);
    return {
      data: {
        meetings: rows.map(({ link: _link, number: _number, call_id: _call, history: _history, ...row }) => row),
      },
      untrusted,
    };
  },
  'meetings.yours.list': (_input, context) => ({
    data: {
      chosen: 2,
      notes_calendars: 1,
      unread: 0,
      problem: null,
      meetings: [26, 50].map((hours, i) => ({
        id: `demo-yours-${i + 1}`,
        starts_at: onTheHour(context, hours),
        ends_at: onTheHour(context, hours + 1),
        platform: 'google_meet',
        planned: null,
        notes: i === 0 ? 'soon' : null,
      })),
    },
    untrusted: {
      'meetings[0].title': text('Weekly planning', 'party'),
      'meetings[0].calendar': text('Work', 'party'),
      'meetings[1].title': text('Photo review for the spring shop', 'party'),
      'meetings[1].calendar': text('Work, Studio', 'party'),
    },
  }),
  'meetings.yours.calendars': () => ({
    data: {
      problem: null,
      calendars: [
        { id: 'work', shown: true, busy: true, notes: true, can_note: true },
        { id: 'studio', shown: true, busy: false, notes: false, can_note: true },
      ],
      joins_per_day: 20,
    },
    untrusted: { 'calendars[0].name': text('Work', 'party'), 'calendars[1].name': text('Studio', 'party') },
  }),
  // The work calendar's meetings are the ones it only takes notes in; everywhere else it decides (PANT-4301).
  'meetings.stance.status': (input) => {
    const listens = input.calendar === 'work';
    const meeting = {
      ...(input.id === undefined ? {} : { id: input.id }),
      stance: listens ? 'notes' : 'auto',
      stance_from: listens ? 'calendar' : 'receptionist',
      answer_to_name: true,
      answer_to_name_from: 'receptionist',
    } as const;
    return { data: { meeting } };
  },
  'meetings.show': (input, context) => {
    const { rows, untrusted } = meetings(context);
    const index = Math.max(
      0,
      rows.findIndex((row) => row.id === input.id),
    );
    const meeting = rows[index] as MeetingRecord;
    const words: Untrusted = {};
    for (const field of ['title', 'organiser']) {
      const value = untrusted[`meetings[${index}].${field}`];
      if (value) words[`meeting.${field}`] = value;
    }
    return { data: { meeting }, untrusted: words };
  },
  'booking.list': (_input, context) => {
    const { rows, untrusted } = bookings(context);
    return { data: { bookings: rows, cannot_book: null }, untrusted };
  },
  'contacts.list': (_input, context) => {
    const people: PersonRow[] = PEOPLE.map((person, i) => ({
      contact_id: `demo-contact-${i + 1}`,
      names: [{}],
      last_at: minutesFrom(context, -person.minutes),
      conversations: person.conversations,
      level: i === 1 ? 'client' : null,
    }));
    const words: Untrusted = {};
    PEOPLE.forEach((person, i) => {
      words[`people[${i}].names[0].name`] = text(person.name, 'party');
      words[`people[${i}].phone`] = text(person.phone, 'party');
      if (person.email) words[`people[${i}].email`] = text(person.email, 'party');
    });
    return { data: { people, total: people.length }, untrusted: words };
  },
  'contacts.levels.list': (_input, context) => ({
    data: {
      levels: [
        { id: 'public', name: 'Anyone', kind: 'sayable', count: 2 },
        { id: 'client', name: 'Clients', kind: 'sayable', count: 1 },
      ],
      contacts: [
        {
          contact_id: 'demo-contact-2',
          level: 'client',
          handover_id: null,
          handover_source: null,
          handover_status: null,
          updated_at: minutesFrom(context, -3000),
        },
      ],
    },
  }),
  'contacts.outbox.list': (input) => ({
    data: {
      receptionist: input.slug,
      adapter: 'none',
      chosen: false,
      auto_send: false,
      counts: { waiting: 0, sent: 0, dropped: 0, failed: 0 },
      proposals: [],
      next: NEEDS_INSTALL,
    },
  }),
  'replies.list': () => ({ data: { replies: [] } }),
  'outgoing.list': () => ({ data: { sends: [] } }),
  'inbound.list': () => ({ data: { threads: [] } }),
  'channels.list': () => ({ data: { channels: [{ adapter: 'phone', state: 'ready' }] } }),
  'knowledge.list': () => ({ data: { count: FACTS.length } }),
  'knowledge.facts.list': (input) => {
    const facts: KnowledgeFact[] = FACTS.map((fact, i) => ({
      id: i + 1,
      group: fact.group,
      use: 'say',
      from: 'hand',
      state: 'kept',
      edited: false,
      change: 'new',
      gone: false,
      look: fact.group === 'contact',
      entry: `demo-entry-${i + 1}`,
    }));
    const words: Untrusted = {};
    FACTS.forEach((fact, i) => {
      words[`facts[${i}].title`] = text(fact.title, 'operator');
      words[`facts[${i}].body`] = text(fact.body, 'operator');
    });
    return {
      data: {
        receptionist: input.slug,
        reading: null,
        facts,
        list: null,
        kept: facts.length,
        open: 0,
        others: [],
        looks: [],
        gaps: [],
        receptionists: [
          { slug: input.slug, uses: true, answering: true, why_not: null, changes: [], changes_answering: [] },
        ],
      },
      untrusted: words,
    };
  },
  'assistants.list': () => ({
    data: {
      assistants: ASSISTANTS.map((one, i) => ({
        slug: one.slug,
        character: null,
        voice: null,
        derived: false,
        roles: [{ role: EXAMPLE_SLUG, audience: 'outside' as const, default: i === 0 }],
      })),
    },
    untrusted: Object.fromEntries(
      ASSISTANTS.flatMap((one, i) => [
        [`assistants[${i}].name`, text(one.name, 'operator')],
        [`assistants[${i}].tone`, text(one.tone, 'operator')],
      ]),
    ),
  }),
  'character.show': (input) => ({
    data: {
      receptionist: input.slug,
      id: null,
      installed: false,
      adapter: null,
      imported_at: null,
      states: [],
      fallbacks: [],
      defaultBackground: null,
      sheet: null,
      wiki: [],
      hasLayers: false,
      mouthShapes: [],
      models: [],
    },
  }),
  'character.list': () => ({ data: { characters: [] } }),
  'character.flayr.status': () => ({ data: { linked: false, base_url: '' } }),
  'character.gallery': () => ({
    data: { backgrounds: [], background: null, images: [], states: [], preview: null },
  }),
  'roles.show': () => ({
    data: {
      roles: [
        {
          role: EXAMPLE_SLUG,
          audience: 'outside',
          default_assistant: 'robin',
          allowed: ['robin', 'sky'],
          derived: false,
          pick: 'mix',
          mix: { weights: { robin: 50, sky: 50 }, keep_per_contact: true, turn: 'call' },
        },
      ],
    },
  }),
  'assistants.compare': () => ({
    data: {
      min_calls: 20,
      roles: [
        {
          role: EXAMPLE_SLUG,
          verdict: 'Not enough calls yet to say which answers better.',
          assistants: [
            {
              assistant: 'robin',
              calls: 14,
              from_mix: 14,
              score: 82,
              scored_calls: 12,
              outcomes: { forwarded: 5, message_taken: 7, ended: 2 },
              average_seconds: 95,
              hang_ups: 1,
              enough_calls: false,
            },
            {
              assistant: 'sky',
              calls: 11,
              from_mix: 11,
              score: 78,
              scored_calls: 10,
              outcomes: { forwarded: 3, message_taken: 6, ended: 2 },
              average_seconds: 128,
              hang_ups: 0,
              enough_calls: false,
            },
          ],
        },
      ],
    },
  }),
  'numbers.list': (_input, context) => ({
    data: {
      numbers: [
        {
          id: 'ln_example',
          number: '+13035550142',
          account: EXAMPLE_SLUG,
          receptionist: EXAMPLE_SLUG,
          assistant: 'robin',
          allowed: ['robin', 'sky'],
          company: 'Example phone company',
          state: 'live',
          problem: null,
          last_call_at: minutesFrom(context, -42),
          name_lookup: false,
        },
      ],
    },
    untrusted: { 'numbers[0].label': text('Main line', 'operator') },
  }),
  'intake.list': (input, context) => ({
    data: {
      interviews: [
        {
          name: 'first-setup',
          state: 'finished',
          started_at: minutesFrom(context, -9 * 24 * 60),
          updated_at: minutesFrom(context, -9 * 24 * 60 + 25),
          sessions: 1,
          receptionists: input.slug ? 1 : 0,
        },
      ],
    },
  }),
  'settings.recording': (input) => ({
    data: {
      receptionist: input.slug,
      wording: 'short',
      first_words: ['Hello, this is Nora with Example Studio, on a recorded line. Who am I speaking with?'],
      greetings: 1,
      later: 'This call is on a recorded line.',
      long_added: false,
      next: NEEDS_INSTALL,
    },
  }),
  'settings.thinking': (input) => ({
    data: {
      receptionist: input.slug,
      mode: 'default',
      now: 'quick',
      front: { adapter: 'demo', company: 'Example model company', model: 'example-quick' },
      deep: null,
      problem: null,
      quick_cost: null,
      layered_cost: null,
      talks: [],
      choices: [],
      prices_as_of: '2026-01-01',
      next: NEEDS_INSTALL,
    },
  }),
};

/** The example answer to `name`, or undefined when the demo has none. */
export function exampleAnswer(
  name: OperationName,
  input: unknown,
  context: ExampleContext,
): { data: unknown; untrusted?: Untrusted } | undefined {
  const answer = EXAMPLES[name] as ((input: unknown, context: ExampleContext) => ExampleAnswer<never>) | undefined;
  return answer?.(input, context);
}
