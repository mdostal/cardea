// The demo's answers for Conversations (s34, PANT-3817): the example calls, filtered and counted as the service does,
// for whichever receptionists the visitor has made. The example business is the one that has calls.
import {
  type CallerSummary,
  type CallSummary,
  type ConversationFilter,
  type ConversationKind,
  type ConversationSummary,
  type OperationOutput,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { EXAMPLE_BRAND, EXAMPLE_SLUG, exampleCalls, text } from './examples';

/** The numbers the example callers rang from, by call. */
const NUMBERS: Readonly<Record<string, string>> = {
  'demo-call-1': '+15550100',
  'demo-call-2': '+15550118',
  'demo-call-3': '+15550134',
};

interface Row {
  call: CallSummary;
  words: { name?: string; about?: string; number?: string };
}

function rowsFor(now: () => number, input: ConversationFilter): Row[] {
  if (input.slugs && !input.slugs.includes(EXAMPLE_SLUG)) return [];
  const { calls, untrusted } = exampleCalls(now);
  const wanted = input.search?.toLowerCase() ?? '';
  const digits = wanted.replace(/\D/g, '');
  return calls
    .map((call, i) => ({
      call,
      words: {
        name: untrustedAt(untrusted, `calls[${i}].caller_name`)?.text,
        about: untrustedAt(untrusted, `calls[${i}].about`)?.text,
        number: NUMBERS[call.id],
      },
    }))
    .filter(
      ({ call, words }) =>
        (!input.line || call.line_id === input.line) &&
        (!input.since || call.ended_at >= input.since) &&
        (!input.until || call.ended_at < input.until) &&
        (wanted === '' ||
          `${words.name ?? ''} ${words.about ?? ''}`.toLowerCase().includes(wanted) ||
          (digits.length > 2 && (words.number ?? '').includes(digits))),
    );
}

const isKind = ({ call }: Row, kind: ConversationKind) =>
  kind === 'call' || (kind === 'missed' ? call.missed !== null : kind === 'message' && call.message_id !== null);

export function demoConversations(
  now: () => number,
  input: ConversationFilter & { types?: ConversationKind[] },
): { data: OperationOutput<'conversations.list'>; untrusted: Untrusted } {
  const all = rowsFor(now, input);
  const { types } = input;
  const shown = types ? all.filter((row) => types.some((kind) => isKind(row, kind))) : all;
  const count = (kind: ConversationKind) => all.filter((row) => isKind(row, kind)).length;
  return {
    data: {
      conversations: shown.map(
        ({ call }): ConversationSummary => ({ ...call, receptionist: EXAMPLE_SLUG, type: 'call', assistant: 'robin' }),
      ),
      counts: {
        all: all.length,
        call: all.length,
        missed: count('missed'),
        message: count('message'),
        meeting: 0,
        typed: 0,
        test: 0,
      },
      next: null,
      not_read: [],
      sensitive_withheld: false,
    },
    untrusted: Object.fromEntries(
      shown.flatMap(({ words }, i) => [
        ...(words.name ? [[`conversations[${i}].caller_name`, text(words.name, 'party')]] : []),
        ...(words.about ? [[`conversations[${i}].about`, text(words.about, 'summary')]] : []),
        ...(words.number ? [[`conversations[${i}].caller_number`, text(words.number, 'carrier')]] : []),
      ]),
    ),
  };
}

export function demoPeople(
  now: () => number,
  input: ConversationFilter,
): { data: OperationOutput<'conversations.people'>; untrusted: Untrusted } {
  const rows = rowsFor(now, input);
  return {
    data: {
      people: rows.map(
        ({ call, words }): CallerSummary => ({
          contact_id: `contact-${call.id}`,
          names: words.name ? [{}] : [],
          calls: 1,
          first_at: call.ended_at,
          last_at: call.ended_at,
          receptionists: [EXAMPLE_SLUG],
        }),
      ),
      total: rows.length,
      withheld: { calls: 0, last_at: null },
      next: null,
      not_read: [],
    },
    untrusted: Object.fromEntries(
      rows.flatMap(({ words }, i) => [
        [`people[${i}].company`, text(EXAMPLE_BRAND, 'operator')],
        ...(words.name ? [[`people[${i}].names[0].name`, text(words.name, 'party')]] : []),
        ...(words.number ? [[`people[${i}].caller_number`, text(words.number, 'carrier')]] : []),
      ]),
    ),
  };
}
