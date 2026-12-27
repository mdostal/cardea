// Filing a heard-out seller or would-be partner (PANT-3540). After the conversation the person is offered to
// the contact book as a draft that carries the kind (`seller` or `partner`) in `trusted.outcome`; what they
// said (name, company, email, the offer, what it costs, how it would work) goes in the `untrusted` half (D38).
//
// One company is one record: a second person from a company already on file joins that record (their
// address is added and they are named in the summary) instead of making a new one. A record that was
// already sent goes back to `waiting` with the new details; the sink updates the record its key names.
// The proposal the call itself made for the same conversation is folded in, so one call is one row.
import { createHash } from 'node:crypto';
import type { HeardOut } from '../calls/hear-out-intake.js';
import {
  type ContactProposal,
  contactProposalSchema,
  deriveInstallRef,
  idempotencyKey,
} from '../contracts/contacts-sink.js';
import type { HeardKind } from '../contracts/index.js';
import type { Store } from '../store/sqlite.js';
import { OUTBOX_OPEN_LIMIT, outboxId } from './store.js';

/** The outcomes a heard-out filing carries; the daily list and the merge look for these. */
export const HEARD_OUT_OUTCOMES: readonly HeardKind[] = ['seller', 'partner'];

const MAX_EMAILS = 10;
const MAX_SUMMARY = 2000;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const refOf = (ref: string, kind: string): string =>
  ID.test(ref) ? ref : `${kind}-${createHash('sha256').update(ref).digest('hex').slice(0, 24)}`;

/** A company name compared loosely: case, punctuation and a trailing legal form do not make two companies. */
export function companyKey(company: string | undefined): string | undefined {
  const words = (company ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '');
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1) ?? '')) words.pop();
  const key = words.join(' ');
  return key === '' ? undefined : key;
}
const LEGAL_FORMS = new Set(['inc', 'llc', 'ltd', 'limited', 'gmbh', 'ag', 'bv', 'sa', 'sro', 'plc', 'co', 'corp']);

const KIND_LABEL: Record<HeardKind, string> = { seller: 'Seller', partner: 'Would-be partner' };

/** The summary of one heard-out person: who they are and what they offered, in their words. */
export function heardOutSummary(heard: HeardOut, onePager = true): string {
  return [
    `${KIND_LABEL[heard.kind]} heard out.`,
    heard.offer === undefined ? undefined : `Offer: ${heard.offer}`,
    heard.cost === undefined ? undefined : `Cost: ${heard.cost}`,
    heard.how === undefined ? undefined : `How it works: ${heard.how}`,
    onePager ? 'A one-page summary was asked for.' : undefined,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

/** The proposal that files one heard-out person; it always files, since the kind alone is worth a line. */
export function proposalFromHeardOut(input: {
  heard: HeardOut;
  /** Whether they were asked for a one-page summary (`house_rules.ask_one_pager`); absent says so. */
  onePager?: boolean;
  /** The conversation they were heard in. */
  kind: 'call' | 'chat' | 'mail' | 'meeting';
  ref: string;
  contactId: string;
  salt: string;
  receptionist: string;
  at: string;
}): ContactProposal | undefined {
  const { heard } = input;
  const parsed = contactProposalSchema.safeParse({
    source: {
      system: 'cardea',
      install: deriveInstallRef(input.salt),
      receptionist: input.receptionist,
      kind: input.kind,
      ref: refOf(input.ref, input.kind),
      at: input.at,
    },
    cardeaContactId: input.contactId,
    untrusted: {
      ...(heard.name === undefined ? {} : { name: heard.name }),
      emails: heard.email === undefined ? [] : [heard.email],
      ...(heard.company === undefined ? {} : { org: heard.company }),
      summary: heardOutSummary(heard, input.onePager).slice(0, MAX_SUMMARY),
    },
    trusted: { outcome: heard.kind },
  });
  return parsed.success ? parsed.data : undefined;
}

const union = (a: readonly string[] = [], b: readonly string[] = []): string[] =>
  [...new Set([...a, ...b])].slice(0, MAX_EMAILS);

/** `next` folded into the record `into` already holds: addresses added, the new person named in the summary. */
function joined(into: ContactProposal, next: ContactProposal): ContactProposal {
  const who = [next.untrusted.name, next.untrusted.emails?.[0] ? `<${next.untrusted.emails[0]}>` : undefined]
    .filter((part) => part !== undefined)
    .join(' ');
  const also = `Also heard from${who === '' ? ' someone else' : `: ${who}`}.\n${next.untrusted.summary ?? ''}`.trim();
  const summary = [into.untrusted.summary, also].filter((s) => s !== undefined && s !== '').join('\n\n');
  return {
    ...into,
    untrusted: {
      ...into.untrusted,
      emails: union(into.untrusted.emails, next.untrusted.emails),
      phones: union(into.untrusted.phones, next.untrusted.phones),
      summary: summary.slice(0, MAX_SUMMARY),
    },
    trusted: {
      ...into.trusted,
      // A company that both sells and wants to partner stays filed as what it was first.
      outcome: into.trusted.outcome,
    },
  };
}

/** The call's own proposal for this conversation, with the heard-out details laid over it. */
function over(call: ContactProposal, heard: ContactProposal): ContactProposal {
  return {
    ...heard,
    untrusted: {
      ...call.untrusted,
      ...heard.untrusted,
      name: heard.untrusted.name ?? call.untrusted.name,
      emails: union(heard.untrusted.emails, call.untrusted.emails),
      phones: union(call.untrusted.phones, heard.untrusted.phones),
      summary: [heard.untrusted.summary, call.untrusted.summary]
        .filter((s) => s !== undefined && s !== '')
        .join('\n\n')
        .slice(0, MAX_SUMMARY),
    },
  };
}

export type FileHeardOutResult =
  | { status: 'queued'; id: string }
  | { status: 'updated'; id: string }
  | { status: 'joined'; id: string }
  | { status: 'full' };

interface Found {
  id: string;
  state: string;
  proposal_json: string;
}

const parse = (json: string): ContactProposal | undefined => {
  const parsed = contactProposalSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : undefined;
};

/**
 * Files one heard-out person in the outbox, in one transaction: into the record of their company when one is
 * on file (and not dropped), else over the call's own proposal for the same conversation, else as a new row.
 */
export async function fileHeardOut(
  db: Store,
  input: { receptionistId: string; proposal: ContactProposal; at: string },
): Promise<FileHeardOutResult> {
  const proposal = contactProposalSchema.parse(input.proposal);
  const key = idempotencyKey(proposal.source, proposal.cardeaContactId);
  const company = companyKey(proposal.untrusted.org);
  return db.transaction(async (tx) => {
    const own = await tx.get<Found>(
      'select id, state, proposal_json from contacts_outbox where receptionist_id = ? and idempotency_key = ?',
      [input.receptionistId, key],
    );
    if (company !== undefined) {
      const candidates = await tx.all<Found>(
        `select id, state, proposal_json from contacts_outbox
           where receptionist_id = ? and idempotency_key != ? and state != 'dropped'
           order by created_at, id`,
        [input.receptionistId, key],
      );
      for (const row of candidates) {
        const held = parse(row.proposal_json);
        if (held === undefined || !HEARD_OUT_OUTCOMES.includes(held.trusted.outcome as HeardKind)) continue;
        if (companyKey(held.untrusted.org) !== company) continue;
        const merged = joined(
          held,
          own === undefined ? proposal : over(parse(own.proposal_json) ?? proposal, proposal),
        );
        await tx.run(
          `update contacts_outbox set proposal_json = ?, state = 'waiting', last_error = null,
             sent_at = null, updated_at = ? where id = ?`,
          [JSON.stringify(contactProposalSchema.parse(merged)), input.at, row.id],
        );
        // The call's own row for this conversation now lives in the company record.
        if (own !== undefined && own.state !== 'sent') {
          await tx.run('delete from contacts_outbox where id = ?', [own.id]);
        }
        return { status: 'joined', id: row.id };
      }
    }
    if (own !== undefined) {
      const call = parse(own.proposal_json);
      const next = contactProposalSchema.parse(call === undefined ? proposal : over(call, proposal));
      await tx.run(
        `update contacts_outbox set proposal_json = ?, state = 'waiting', last_error = null,
           dropped_at = null, sent_at = null, updated_at = ? where id = ?`,
        [JSON.stringify(next), input.at, own.id],
      );
      return { status: 'updated', id: own.id };
    }
    const open = await tx.get<{ n: number }>(
      "select count(*) as n from contacts_outbox where receptionist_id = ? and state in ('waiting', 'failed')",
      [input.receptionistId],
    );
    if ((open?.n ?? 0) >= OUTBOX_OPEN_LIMIT) return { status: 'full' };
    const id = outboxId();
    await tx.run(
      `insert into contacts_outbox (id, receptionist_id, state, idempotency_key, source_kind, source_ref,
         contact_id, proposal_json, created_at, updated_at) values (?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.receptionistId,
        key,
        proposal.source.kind,
        proposal.source.ref,
        proposal.cardeaContactId,
        JSON.stringify(proposal),
        input.at,
        input.at,
      ],
    );
    return { status: 'queued', id };
  });
}

/** The heard-out record that holds `email`, newest first; dropped records are not on file. */
async function heardOutRowFor(db: Store, receptionistId: string, email: string) {
  const address = email.trim().toLowerCase();
  const rows = await db.all<Found>(
    `select id, state, proposal_json from contacts_outbox
       where receptionist_id = ? and state != 'dropped' order by updated_at desc, id`,
    [receptionistId],
  );
  for (const row of rows) {
    const held = parse(row.proposal_json);
    if (held === undefined || !HEARD_OUT_OUTCOMES.includes(held.trusted.outcome as HeardKind)) continue;
    if ((held.untrusted.emails ?? []).some((e) => e.toLowerCase() === address)) {
      return { id: row.id, held, kind: held.trusted.outcome as HeardKind };
    }
  }
  return undefined;
}

/** Whether `email` belongs to a seller or would-be partner on file, and which. */
export async function heardOutKindFor(
  db: Store,
  receptionistId: string,
  email: string,
): Promise<HeardKind | undefined> {
  return (await heardOutRowFor(db, receptionistId, email))?.kind;
}

/**
 * Files an arriving one-pager onto the record of the heard-out person who sent it: the three summary lines are
 * added to the summary, what it says about them to the networking fields, and the record waits again for the
 * operator. Undefined when no seller or would-be partner on file has that address.
 */
export async function fileOnePager(
  db: Store,
  input: {
    receptionistId: string;
    email: string;
    lines: string;
    networking?: ContactProposal['untrusted']['networking'];
    at: string;
  },
): Promise<{ id: string; kind: HeardKind; proposal: ContactProposal } | undefined> {
  return db.transaction(async (tx) => {
    const found = await heardOutRowFor(tx, input.receptionistId, input.email);
    if (found === undefined) return undefined;
    const summary = [found.held.untrusted.summary, `One page received:\n${input.lines}`]
      .filter((s) => s !== undefined && s !== '')
      .join('\n\n');
    const networking = { ...found.held.untrusted.networking, ...input.networking };
    const proposal = contactProposalSchema.parse({
      ...found.held,
      untrusted: {
        ...found.held.untrusted,
        // The newest page is the one that counts: an older summary is cut first.
        summary: summary.length <= MAX_SUMMARY ? summary : summary.slice(summary.length - MAX_SUMMARY),
        ...(Object.keys(networking).length === 0 ? {} : { networking }),
      },
    });
    await tx.run(
      `update contacts_outbox set proposal_json = ?, state = 'waiting', last_error = null,
         sent_at = null, updated_at = ? where id = ?`,
      [JSON.stringify(proposal), input.at, found.id],
    );
    return { id: found.id, kind: found.kind, proposal };
  });
}
