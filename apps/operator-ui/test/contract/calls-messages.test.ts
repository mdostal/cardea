// UI.67: the calls and messages screens against the server's operations registry. The screens are
// rendered with fakes that answer from the shared record fixtures; every operation they call must be
// registered, every input they send must parse with its input schema, every answer they read must be
// an answer the output schema accepts once its untrusted fields are put back, and every untrusted
// field they read must be one the schema marks.
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { untrustedPaths } from '../../../receptionist/src/control/untrusted.ts';
import INDEX from '../../../receptionist/src/operations/index.ts?raw';
import { BOOKING_OPERATIONS, bookingListOperation } from '../../../receptionist/src/operations/ops/booking.ts';
import {
  callsCompareOperation,
  callsListOperation,
  callsNotesOperation,
  callsShowOperation,
} from '../../../receptionist/src/operations/ops/calls.ts';
import { callsScoreOperation } from '../../../receptionist/src/operations/ops/calls-judge.ts';
import { callsReviewsOperation } from '../../../receptionist/src/operations/ops/calls-review.ts';
import { channelsListOperation } from '../../../receptionist/src/operations/ops/channels.ts';
import { CONVERSATIONS_OPERATIONS } from '../../../receptionist/src/operations/ops/conversations.ts';
import {
  messagesListOperation,
  messagesMarkReadOperation,
  messagesShowOperation,
} from '../../../receptionist/src/operations/ops/messages.ts';
import { createOperationRegistry } from '../../../receptionist/src/operations/registry.ts';
import type { CallResult } from '../../src/api/client';
import type { CallSummary, Untrusted } from '../../src/api/operations';
import { ConversationTabs } from '../../src/app/ConversationTabs';
import { sections } from '../../src/app/routes';
import { CallsScreen } from '../../src/screens/Calls';
import { Messages } from '../../src/screens/Messages';
import { conversations } from '../support/conversations';
import { createFakeClient, type Handlers } from '../support/fake-client';
import {
  callRecord,
  callRow,
  done,
  ENDED,
  FORWARDED,
  messageRow,
  messagesUntrusted,
  messageText,
  NOW,
  taken,
} from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

// The registry index also loads operations whose packages this project does not resolve, so the
// screens' operations are built into a registry the same way the index does, and the test checks the
// index lists each of them.
const SCREEN_OPERATIONS = {
  channelsListOperation,
  callsListOperation,
  callsShowOperation,
  callsCompareOperation,
  callsNotesOperation,
  callsReviewsOperation,
  callsScoreOperation,
  messagesListOperation,
  messagesShowOperation,
  messagesMarkReadOperation,
};
const operations = createOperationRegistry([
  ...Object.values(SCREEN_OPERATIONS),
  ...CONVERSATIONS_OPERATIONS,
  bookingListOperation,
]);

/** The operations these screens call. `calls.events` is checked only once the server registers it. */
const USED = [
  'conversations.list',
  'conversations.people',
  'conversations.search',
  'calls.show',
  'calls.compare',
  'calls.notes',
  'calls.reviews',
  'calls.score',
  'messages.list',
  'messages.show',
  'messages.mark_read',
  'booking.list',
  'channels.list',
] as const;
/** Not answered here: `calls.events` as above; `numbers.list` loads the database, and `phone-numbers` tests it. */
const PENDING = ['calls.events', 'numbers.list'] as const;

// A claimed call, a carrier-vouched one, and (shown) a typed one the operator vouched for (PANT-3005): every
// value `vouched_by` takes reaches the contract.
const ROWS = [
  callRow(1, taken('m-1'), 5),
  { ...callRow(2, FORWARDED, 15), vouched_by: 'channel' as const },
  callRow(3, ENDED, 25),
];
const RECORD = {
  ...callRecord(ROWS[0] ?? callRow(1, ENDED, 1), 2),
  summary: null,
  channel_id: 'channel.console',
  runtime_id: 'console',
  path: 'terminal' as const,
  vouched_by: 'terminal' as const,
  research: [],
};
const CALL_UNTRUSTED: Untrusted = {
  'call.transcript[0].text': { text: 'Front desk.', source: 'assistant', truncated: false },
  'call.transcript[1].text': { text: 'A parcel for Sam.', source: 'party', truncated: false },
  'call.summary': { text: 'Caller left a delivery note.', source: 'summary', truncated: false },
};
const MESSAGES = [messageRow(1, false, 5), messageRow(2, true, 10)];
const MESSAGES_UNTRUSTED = messagesUntrusted([messageText(1), messageText(2)]);
const MESSAGE_UNTRUSTED: Untrusted = {
  'message.caller_name': { text: 'Sam Example 1', source: 'party', truncated: false },
  'message.callback_number': { text: '555-0111', source: 'party', truncated: false },
  'message.summary': { text: 'Caller 1 asked about a delivery.', source: 'summary', truncated: false },
};

interface Exchange {
  name: string;
  input: unknown;
  answer: CallResult<unknown>;
}

/** Answers from the fixtures and records each input with the answer the screen got. */
function recordingHandlers(log: Exchange[]): Handlers {
  const answers: Record<string, (input: never) => CallResult<unknown>> = {
    'calls.notes': () =>
      done(
        {
          state: 'written',
          summary: null,
          decisions: [{}],
          topics: [{ points: [{}] }],
          actions: [
            {
              index: 0,
              owner: 'someone',
              kind: 'request',
              from: 'cardea',
              due: '2026-01-06',
              done: false,
              done_at: null,
            },
            {
              index: 1,
              owner: 'caller',
              owner_name: null,
              kind: 'agreed',
              words: null,
              said_by: null,
              from: 'circleback',
              due: null,
              due_words: null,
              done: true,
              done_at: '2026-01-02T11:00:00.000Z',
            },
          ],
        },
        Object.fromEntries(
          [
            'summary',
            'decisions[0].text',
            'decisions[0].words',
            'decisions[0].said_by',
            'actions[0].due_words',
            'topics[0].title',
            'topics[0].points[0].text',
            'actions[0].text',
            'actions[0].owner_name',
            'actions[0].words',
            'actions[0].said_by',
            'actions[1].text',
          ].map((path) => [path, { source: 'summary' as const, text: 'Example data', truncated: false }]),
        ),
      ),
    'calls.compare': () =>
      done(
        { state: 'compared', cardea: { seconds: 95 }, circleback: { seconds: 98 } },
        Object.fromEntries(
          [
            'missed',
            'matches',
            ...['cardea', 'circleback'].flatMap((name) =>
              ['attendees', 'actions', 'decisions', 'notes', 'transcript'].map((field) => `${name}.${field}`),
            ),
          ].map((path) => [path, { source: 'summary' as const, text: 'Example data', truncated: false }]),
        ),
      ),
    'conversations.list': (input) =>
      conversations([
        {
          call: ROWS[0] as CallSummary,
          name: 'Sam Example',
          about: 'A parcel.',
          number: '+13035550100',
          listed: 'S EXAMPLE',
        },
        { call: ROWS[1] as CallSummary },
        { call: ROWS[2] as CallSummary, type: 'test' },
      ])(input, {}) as CallResult<unknown>,
    'conversations.people': () =>
      done(
        {
          people: [
            {
              contact_id: 'ct_1',
              names: [{}],
              calls: 2,
              first_at: NOW.toISOString(),
              last_at: NOW.toISOString(),
              receptionists: ['front-desk'],
            },
          ],
          total: 1,
          withheld: { calls: 1, last_at: NOW.toISOString() },
          next: null,
          not_read: [],
        },
        {
          'people[0].company': { text: 'Example Studio', source: 'operator', truncated: false },
          'people[0].names[0].name': { text: 'Sam Example', source: 'party', truncated: false },
          'people[0].caller_number': { text: '+13035550100', source: 'carrier', truncated: false },
          'people[0].listed_as': { text: 'S EXAMPLE', source: 'carrier', truncated: false },
        },
      ),
    'conversations.search': () =>
      done(
        {
          lines: [
            {
              receptionist: 'front-desk',
              conversation: 'c-0001',
              type: 'meeting',
              started_at: NOW.toISOString(),
              meeting_id: 'mt-1',
              kind: 'said',
              line: 2,
              at_ms: 65_000,
              role: 'party',
            },
          ],
          found: 1,
          conversations: 1,
          waiting: 0,
          next: null,
          not_read: [],
        },
        {
          'lines[0].meeting_title': { text: 'Roof planning', source: 'party', truncated: false },
          'lines[0].caller_name': { text: 'Sam Example', source: 'party', truncated: false },
          'lines[0].speaker': { text: 'Sam', source: 'party', truncated: false },
          'lines[0].text': { text: 'Where is my parcel?', source: 'party', truncated: false },
        },
      ),
    'channels.list': () => done({ receptionist: 'front-desk', channels: [] }),
    'booking.list': () => done({ bookings: [], cannot_book: null }),
    'calls.show': () => done({ call: RECORD }, CALL_UNTRUSTED),
    'calls.reviews': () => done({ reviews: [] }),
    'calls.score': () => done({ call_id: 'c-0001', score: null, review: null, other_notes: null }),
    'messages.list': () => done({ messages: MESSAGES }, MESSAGES_UNTRUSTED),
    'messages.show': () =>
      done(
        { message: { id: 'm-1', call_id: 'c-0001', created_at: NOW.toISOString(), read: false, read_at: null } },
        MESSAGE_UNTRUSTED,
      ),
    'messages.mark_read': () => done({ id: 'm-1', read_at: NOW.toISOString(), changed: true }),
  };
  return Object.fromEntries(
    Object.entries(answers).map(([name, answer]) => [
      name,
      (input: never) => {
        const result = answer(input);
        log.push({ name, input, answer: result });
        return result;
      },
    ]),
  ) as Handlers;
}

async function exercise(): Promise<Exchange[]> {
  const log: Exchange[] = [];
  const { client, calls: made } = createFakeClient(recordingHandlers(log));
  const services = fakeServices({ client });
  const calls = createElement(Route, { path: '/calls/:id?' }, createElement(CallsScreen, { now: () => NOW }));
  const mount = (path: string, screen = calls) => renderScreen(screen, { services, path });

  const section = sections.find((s) => s.path === '/calls');
  if (!section) throw new Error('Missing Conversations');
  renderScreen(createElement(ConversationTabs, { section, location: '/calls' }), { services, path: '/calls' });
  await waitFor(() => expect(log.some((e) => e.name === 'booking.list')).toBe(true));
  cleanup();
  mount('/calls');
  await waitFor(() => expect(document.querySelectorAll('[data-call]')).toHaveLength(2));
  await userEvent.setup().click(screen.getByRole('button', { name: 'Tests 1' }));
  await waitFor(() => expect(document.querySelectorAll('[data-call]')).toHaveLength(1));
  cleanup();
  mount('/calls?type=calls&when=week&q=parcel');
  await screen.findByRole('list', { name: 'What was said' });
  cleanup();
  mount('/calls?view=people&when=week&line=ln_1&q=sam');
  await screen.findByRole('list', { name: 'People who called' });
  cleanup();
  mount('/calls/c-0001');
  await screen.findByRole('list', { name: 'Transcript' });
  await screen.findByLabelText('Who called');
  // The call the operator vouched for at the terminal says so; a claimed or carrier-vouched one does not.
  expect(screen.getByText('the operator, at the terminal').getAttribute('data-vouched-by')).toBe('terminal');
  cleanup();
  mount('/messages', createElement(Messages));
  const list = await screen.findByRole('list', { name: 'Messages' });
  await userEvent.setup().click(within(list).getByRole('button', { name: 'Mark read' }));
  await waitFor(() => expect(log.some((e) => e.name === 'messages.mark_read')).toBe(true));
  await act(async () => {});
  cleanup();

  // Every call the screens made was answered by a recorded handler, apart from operations not yet on the server.
  const unanswered = made.filter((c) => !log.some((e) => e.input === c.input));
  expect(unanswered.map((c) => c.name).filter((name) => !(PENDING as readonly string[]).includes(name))).toEqual([]);
  return log;
}

/** The answer as the server builds it: `data` with each untrusted field put back at its path. */
function rebuild(answer: CallResult<unknown>): unknown {
  if (answer.kind !== 'done') throw new Error('not a done answer');
  const whole = structuredClone(answer.data) as Record<string, unknown>;
  for (const [path, value] of Object.entries(answer.untrusted)) {
    const keys = path.replace(/^\$\./, '').match(/[^.[\]]+/g) ?? [];
    let at: Record<string, unknown> = whole;
    for (const key of keys.slice(0, -1)) at = at[key] as Record<string, unknown>;
    at[keys.at(-1) as string] = value.text;
  }
  return whole;
}

/** Fills a marked field the fixture left out with null, as the server does for an absent value. */
function withNulls(name: string, whole: unknown): unknown {
  const op = operations.get(name);
  if (!op) return whole;
  for (const { path } of untrustedPaths(op.output)) {
    const keys = path.split('.');
    const fill = (node: unknown, rest: string[]): void => {
      const [head, ...tail] = rest;
      if (head === undefined || node === null || typeof node !== 'object') return;
      const array = head.endsWith('[]');
      const key = array ? head.slice(0, -2) : head;
      const value = (node as Record<string, unknown>)[key];
      if (tail.length === 0) {
        if (!(key in (node as object))) (node as Record<string, unknown>)[key] = null;
        return;
      }
      if (array && Array.isArray(value)) for (const item of value) fill(item, tail);
      else fill(value, tail);
    };
    fill(whole, keys);
  }
  return whole;
}

const shape = (path: string) => path.replace(/^\$\./, '').replace(/\[\d+\]/g, '[]');

describe('UI.67 calls and messages contract', () => {
  it('screens match the operations', async () => {
    for (const name of USED) expect(operations.get(name), name).toBeDefined();
    const listed = INDEX.slice(INDEX.indexOf('ALL_OPERATIONS'));
    for (const id of Object.keys(SCREEN_OPERATIONS))
      expect(listed, `${id} is in the registry index`).toContain(`  ${id},`);
    // `booking.list`, read for the count of what waits at the top of Conversations (PANT-3615), is listed through
    // its group.
    expect(listed, 'BOOKING_OPERATIONS is in the registry index').toContain('  ...BOOKING_OPERATIONS,');
    expect(BOOKING_OPERATIONS).toContain(bookingListOperation);

    const log = await exercise();
    expect(new Set(log.map((e) => e.name))).toEqual(new Set(USED));

    for (const { name, input, answer } of log) {
      const op = operations.get(name);
      if (!op) throw new Error(`${name} is not registered`);
      const parsedInput = op.input.safeParse(input);
      expect(parsedInput.success, `${name} input: ${JSON.stringify(parsedInput.error?.issues)}`).toBe(true);
      const parsedOutput = op.output.safeParse(withNulls(name, rebuild(answer)));
      expect(parsedOutput.success, `${name} output: ${JSON.stringify(parsedOutput.error?.issues)}`).toBe(true);

      // Every untrusted field the screens read is one the output schema marks, from the same source.
      if (answer.kind !== 'done') continue;
      const marked = new Map(untrustedPaths(op.output).map((p) => [p.path, p.source]));
      for (const [path, value] of Object.entries(answer.untrusted)) {
        expect(marked.has(shape(path)), `${name}: ${path} is not marked untrusted`).toBe(true);
        if (marked.get(shape(path)) === 'summary') expect(value.source, path).toBe('summary');
      }
    }

    // Operations the screens use once the server has them; until then the screen hides what they feed.
    for (const name of PENDING) {
      if (operations.get(name))
        expect(
          operations.get(name)?.input.safeParse({ slug: 'front-desk', call_id: 'c-0001', limit: 500 }).success,
        ).toBe(true);
    }
  });
});
