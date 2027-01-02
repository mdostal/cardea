// The service's `conversations.list` over given calls, for the tests of Conversations: filtered, counted and paged as
// the real one does it (apps/receptionist/src/operations/ops/conversations.ts).
import type {
  CallSummary,
  ConversationKind,
  ConversationType,
  Untrusted,
  UntrustedText,
} from '../../src/api/operations';
import type { Handler } from './fake-client';

export interface Held {
  call: CallSummary;
  by?: string;
  type?: ConversationType;
  name?: string;
  about?: string;
  number?: string;
  listed?: string;
}

/** A mark of test or spam comes first (PANT-4926). */
const typeOf = ({ call, type }: Held): ConversationType =>
  call.label === 'test' || call.label === 'spam'
    ? call.label
    : (type ?? (call.path === 'meeting' ? 'meeting' : call.path === 'phone' ? 'call' : 'typed'));
const archived = (held: Held) => (held.call.archived_at ?? null) !== null;
/** An archived one is only in `archived`. */
const isKind = (held: Held, kind: ConversationKind) =>
  kind === 'archived'
    ? archived(held)
    : !archived(held) &&
      (kind === 'missed'
        ? held.call.missed !== null
        : kind === 'message'
          ? held.call.message_id !== null
          : typeOf(held) === kind);
const LISTED: readonly ConversationKind[] = ['call', 'meeting', 'typed'];
const said = (text: string, source: UntrustedText['source']): UntrustedText => ({ text, source, truncated: false });

export function conversations(
  held: readonly (Held | CallSummary)[],
  options: { notRead?: () => string[]; withheld?: boolean } = {},
): Handler<'conversations.list'> {
  const all = held.map((one) => ('call' in one ? one : { call: one }));
  return (input) => {
    const notRead = options.notRead?.() ?? [];
    const words = input.search?.toLowerCase() ?? '';
    const digits = words.replace(/\D/g, '');
    const by = (one: Held) => one.by ?? 'front-desk';
    const found = all
      .filter(
        (one) =>
          (!input.slugs || input.slugs.includes(by(one))) &&
          !notRead.includes(by(one)) &&
          (!input.line || one.call.line_id === input.line) &&
          (!input.since || one.call.ended_at >= input.since) &&
          (!input.until || one.call.ended_at < input.until) &&
          (words === '' ||
            `${one.name ?? ''} ${one.about ?? ''}`.toLowerCase().includes(words) ||
            (digits !== '' && (one.number ?? '').includes(digits))),
      )
      .sort((a, b) => b.call.ended_at.localeCompare(a.call.ended_at));
    const count = (kind: ConversationKind) => found.filter((one) => isKind(one, kind)).length;
    const wanted = found.filter((one) =>
      (input.types ?? LISTED).some((kind) => isKind(one, kind)),
    );
    const from = Number(input.cursor ?? 0);
    const limit = input.limit ?? 50;
    const page = wanted.slice(from, from + limit);
    const untrusted: Untrusted = {};
    if (!options.withheld)
      page.forEach((one, i) => {
        if (one.name) untrusted[`conversations[${i}].caller_name`] = said(one.name, 'party');
        if (one.about) untrusted[`conversations[${i}].about`] = said(one.about, 'summary');
        if (one.number) untrusted[`conversations[${i}].caller_number`] = said(one.number, 'carrier');
        if (one.listed) untrusted[`conversations[${i}].listed_as`] = said(one.listed, 'carrier');
      });
    return {
      kind: 'done',
      data: {
        conversations: page.map((one) => ({ ...one.call, receptionist: by(one), type: typeOf(one), assistant: null })),
        counts: {
          all: LISTED.reduce((sum, kind) => sum + count(kind), 0),
          call: count('call'),
          missed: count('missed'),
          message: count('message'),
          meeting: count('meeting'),
          typed: count('typed'),
          test: count('test'),
          spam: count('spam'),
          archived: count('archived'),
        },
        next: from + limit < wanted.length ? String(from + limit) : null,
        not_read: notRead,
        sensitive_withheld: options.withheld ?? false,
      },
      untrusted,
    };
  };
}
