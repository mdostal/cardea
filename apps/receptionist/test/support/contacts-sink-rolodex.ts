// Test support for `contacts_sink.rolodex` (PANT-2882): a fake `rolodex serve` that behaves as Rolodex
// `dev` does for a caller whose writes are published at once, the read-back of a Rolodex card in the
// shape Cardea proposed it, and the conformance tests Rolodex does not pass. The default run uses the
// fake; the live test uses the same read-back and gaps against a real `rolodex serve`.
import type { Harness, HarnessExpect } from '@cardea/conversation/testing';
import type { ContactProposal, ContactsSink } from '../../src/contracts/contacts-sink.js';

interface Leaf {
  value: string;
  trust: string;
  writer: string;
}

/** A Rolodex card as `get` returns it to the operator. */
export interface HeldContact {
  id: string;
  source?: { system: string; install?: string; agent?: string; kind: string; ref: string; at: string };
  untrusted?: { name?: Leaf; org?: Leaf; title?: Leaf; summary?: Leaf; met?: { where: Leaf } };
  emails: string[];
  phones: string[];
  handles?: { kind: string; value: string }[];
  tags: string[];
}

/** What Rolodex holds for one card, in the shape Cardea proposed it. */
export function asProposal(contact: HeldContact): ContactProposal {
  const source = contact.source ?? { system: '', kind: '', ref: '', at: '' };
  const tag = (prefix: string) => contact.tags.find((t) => t.startsWith(prefix))?.slice(prefix.length);
  const u = contact.untrusted ?? {};
  return {
    source: {
      system: 'cardea',
      install: source.install ?? '',
      receptionist: source.agent ?? '',
      kind: source.kind as ContactProposal['source']['kind'],
      ref: source.ref.replace(/:ct_[a-z0-9]+$/, ''),
      at: source.at,
    },
    cardeaContactId: tag('cardea:ct_') === undefined ? '' : `ct_${tag('cardea:ct_')}`,
    untrusted: {
      ...(u.name && { name: u.name.value }),
      ...(contact.emails.length > 0 && { emails: contact.emails }),
      ...(contact.phones.length > 0 && { phones: contact.phones }),
      ...(contact.handles?.length && { handles: contact.handles }),
      ...(u.org && { org: u.org.value }),
      ...(u.title && { title: u.title.value }),
      ...(u.met && { met: { where: u.met.where.value } }),
      ...(u.summary && { summary: u.summary.value }),
    } as ContactProposal['untrusted'],
    trusted: {
      ...(tag('cardea-level:') && { level: tag('cardea-level:') }),
      ...(tag('cardea-outcome:') && { outcome: tag('cardea-outcome:') }),
    } as ContactProposal['trusted'],
  };
}

/**
 * Where Rolodex (dev 2f6bfa1, contacts-slot/1.3) differs from the conformance suite. None is a Cardea fix:
 * each needs a Rolodex change or an operator decision on the ticket.
 */
export const KNOWN_GAPS: Record<string, string> = {
  'updates the one record':
    'Rolodex keeps one card per person: a new conversation with the same email or phone updates it',
  'never flattens':
    'Rolodex intros join contact ids and Cardea has only the names said, so the intro is not sent; a non-LinkedIn address offered as LinkedIn is kept as other',
};

/** The harness with each known gap run as an expected failure, so it fails here once Rolodex changes. */
export function withKnownGaps<E extends HarnessExpect>(h: Harness<E> & { it: { fails: Harness['it'] } }): Harness<E> {
  return {
    describe: h.describe,
    expect: h.expect,
    it(name, fn) {
      const gap = Object.keys(KNOWN_GAPS).find((prefix) => name.startsWith(prefix));
      if (gap === undefined) h.it(name, fn);
      else h.it.fails(`${name} [known Rolodex difference: ${KNOWN_GAPS[gap]}]`, fn);
    },
  };
}

/**
 * One sink per install, as in a deployment: each install has its own Rolodex caller and scope, so two
 * installs never share a card. `sinkFor` gets the install's place in order of first use (0, 1, ...).
 */
export function perInstall(sinkFor: (index: number) => ContactsSink): ContactsSink {
  const sinks = new Map<string, ContactsSink>();
  const of = (install: string) => {
    const sink = sinks.get(install) ?? sinkFor(sinks.size);
    sinks.set(install, sink);
    return sink;
  };
  return {
    propose: (proposal) => of(proposal.source.install).propose(proposal),
    log: (interaction) => of(interaction.source.install).log(interaction),
    forget: (target) => of(target.install).forget(target),
  };
}

type Body = Record<string, unknown>;
interface Sent {
  source: { ref: string } & Body;
  contact: { emails: string[]; phones: string[]; handles: HeldContact['handles']; tags: string[]; untrusted: Body };
}

const phoneKey = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 ? digits : undefined;
};

/**
 * A fake `rolodex serve` for one caller whose writes are published at once. Like Rolodex `dev` it keeps
 * one card per person (a source ref it knows, else a shared email or phone), holds guest text as labelled
 * leaves, places a conversation only on a card it has, and lets the caller delete a card it created (PANT-3057).
 */
export function fakeRolodexService() {
  const cards = new Map<string, HeldContact>();
  const refs = new Map<string, string>();
  let next = 0;
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  function match({ source, contact }: Sent) {
    const known = refs.get(source.ref);
    if (known) return cards.get(known);
    const emails = new Set(contact.emails.map((e) => e.toLowerCase()));
    const phones = new Set(contact.phones.map(phoneKey).filter(Boolean));
    return [...cards.values()].find(
      (c) => c.emails.some((e) => emails.has(e.toLowerCase())) || c.phones.some((p) => phones.has(phoneKey(p))),
    );
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const op = String(input).slice(String(input).lastIndexOf('/') + 1);
    const body = JSON.parse(String(init?.body)) as Body;
    if (op === 'upsert') {
      const sent = body as unknown as Sent;
      const existing = match(sent);
      const id = existing?.id ?? `c-${++next}`;
      const untrusted = Object.fromEntries(
        Object.entries(sent.contact.untrusted).map(([key, value]) => [
          key,
          key === 'met'
            ? { where: { value: (value as { where: string }).where, trust: 'untrusted', writer: 'cardea' } }
            : { value, trust: 'untrusted', writer: 'cardea' },
        ]),
      );
      cards.set(id, {
        id,
        source: sent.source as HeldContact['source'],
        untrusted,
        emails: sent.contact.emails,
        phones: sent.contact.phones,
        ...(sent.contact.handles?.length ? { handles: sent.contact.handles } : {}),
        tags: sent.contact.tags,
      });
      refs.set(sent.source.ref, id);
      return answer(200, { contact: { id }, created: !existing });
    }
    if (op === 'log') {
      const { contactId } = body.interaction as { contactId: string };
      return cards.has(contactId)
        ? answer(200, { interaction: { id: `i-${++next}` } })
        : answer(404, { error: 'not found' });
    }
    if (op === 'delete') {
      const id = body.id as string;
      for (const [ref, held] of refs) if (held === id) refs.delete(ref);
      return answer(200, { deleted: cards.delete(id) });
    }
    return answer(404, { error: 'not found' });
  };

  return { fetch, card: (id: string) => cards.get(id) };
}
