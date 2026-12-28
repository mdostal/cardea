// `contacts_sink.rolodex`: offers the people a receptionist meets to a Rolodex contact book over
// contacts-slot/1 (PANT-2882). Two ways in, one adapter:
//
// - `serve`: straight to `rolodex serve` (`POST <url>/v1/<op>`), signed with the caller's token
//   (Bearer, X-Rolodex-Scopes, X-Rolodex-Ts, X-Rolodex-Sig). The token is the one Rolodex's callers
//   file names for this install, so Cardea writes into `client:<install>` only.
// - `pantheon`: through core-api (`POST <url>/api/contacts/<op>`) with the install's caller token;
//   core-api decides the scope, so the body carries none.
//
// Cardea is always a caller, never the host: every write lands in Rolodex's review queue until the
// operator accepts it there. What the other party said goes in Rolodex's labelled `untrusted` block
// (name, org, title, summary, where they were met; their networking account joins the summary). Addresses, phones and handles go as plain
// identifiers, which is how Rolodex matches a person, so only values shaped like one are sent; anything
// else is dropped. Rolodex keeps a conversation's summary unlabelled, so a logged conversation carries
// Cardea's own words only. An intro is not sent (Rolodex intros join contact ids, and Cardea has only
// the names the other party said), no link is made (the one Cardea could make, `works_at` an org the
// guest named, would put guest text in an unlabelled field), and `level_reason` never leaves Cardea. Nothing here logs; an error names the failure, never the token,
// the request or what Rolodex answered. A failure throws, so the outbox marks the row `failed` and the
// next send tries again.
//
// The adapter keeps a small ledger in its own storage: which Rolodex record each offer became and
// which conversations were logged, ids only. `log` and `forget` use it, because a caller can neither
// search nor read the review queue.
import { createHash, createHmac } from 'node:crypto';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  CONTACTS_SINK_CAPABILITY,
  type ContactInteraction,
  type ContactProposal,
  type ContactsSink,
  type ForgetTarget,
  idempotencyKey,
  type UntrustedContact,
} from '../../contracts/contacts-sink.js';

export const ROLODEX_SINK_ID = 'contacts_sink.rolodex' as const;
/** The token `rolodex serve` knows this install by (its callers file). */
export const ROLODEX_SERVICE_TOKEN = 'SERVICE_TOKEN';
/** The install's caller token for core-api (Pantheon). */
export const ROLODEX_CALLER_TOKEN = 'CALLER_TOKEN';
export const ROLODEX_MODES = ['serve', 'pantheon'] as const;
const TIMEOUT_MS = 15_000;
const LEDGER_KEY = 'rolodex-ledger';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
/** https, or http to this machine only: the token must not cross a network in the clear. */
const endpoint = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname));
  }, 'use an https address, or http to this machine only, with no user, query or fragment');

export const rolodexSettingsSchema = z.strictObject({
  mode: z.enum(ROLODEX_MODES),
  url: endpoint,
  /** `client:<install>`, as Rolodex's callers file names this install. Only `serve` uses it. */
  scope: z
    .string()
    .regex(/^client:[a-z0-9][a-z0-9-]*$/, 'a scope looks like client:<install>')
    .optional(),
});
export type RolodexSettings = z.infer<typeof rolodexSettingsSchema>;

/** Rolodex could not be reached, or did not answer in time. */
export class RolodexUnreachable extends Error {
  override readonly name = 'RolodexUnreachable';
}
/** Rolodex refused the token or the grant (401, 403). */
export class RolodexDenied extends Error {
  override readonly name = 'RolodexDenied';
}
/** Rolodex knows no accepted contact for this person yet: the operator has not accepted the offer. */
export class RolodexNotAccepted extends Error {
  override readonly name = 'RolodexNotAccepted';
}
/** Rolodex refused the request (another 4xx). */
export class RolodexRefused extends Error {
  override readonly name = 'RolodexRefused';
}
/** Rolodex failed (5xx) or answered something that is not contacts-slot/1. */
export class RolodexFailed extends Error {
  override readonly name = 'RolodexFailed';
}
/** Logged before the person was offered from this install. */
export class RolodexUnknownContact extends Error {
  override readonly name = 'RolodexUnknownContact';
}

export interface RolodexSinkOptions {
  settings: RolodexSettings;
  token: Secret;
  storage: { get(key: string): Promise<string | undefined>; set(key: string, value: string): Promise<void> };
  fetch?: typeof fetch;
  now?: () => number;
}

type Op = 'upsert' | 'log' | 'delete';

/** `hex(HMAC-SHA256(token, METHOD\npath\nsha256hex(body)\nscopes\nts))`, as `rolodex serve` checks it. */
export function rolodexSignature(token: string, parts: { path: string; body: string; scopes: string; ts: string }) {
  const digest = createHash('sha256').update(parts.body, 'utf8').digest('hex');
  return createHmac('sha256', token)
    .update(`POST\n${parts.path}\n${digest}\n${parts.scopes}\n${parts.ts}`)
    .digest('hex');
}

function client(options: RolodexSinkOptions) {
  const { settings, token } = options;
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const base = settings.url.replace(/\/+$/, '');
  let scopes: string | undefined;
  if (settings.mode === 'serve') {
    if (!settings.scope)
      throw new RolodexRefused('contacts_sink.rolodex: serve mode needs a scope (client:<install>).');
    const scope = { kind: 'client', id: settings.scope.slice('client:'.length) };
    scopes = JSON.stringify({ read: [scope], write: scope });
  }

  return async function call(op: Op, request: Record<string, unknown>): Promise<unknown> {
    const url = new URL(settings.mode === 'serve' ? `${base}/v1/${op}` : `${base}/api/contacts/${op}`);
    const body = JSON.stringify(request);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${token.reveal()}`,
    };
    if (scopes !== undefined) {
      const ts = String(now());
      headers['x-rolodex-scopes'] = scopes;
      headers['x-rolodex-ts'] = ts;
      headers['x-rolodex-sig'] = rolodexSignature(token.reveal(), { path: url.pathname, body, scopes, ts });
    }
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new RolodexUnreachable(`contacts_sink.rolodex: ${op} could not reach Rolodex.`);
    }
    const status = response.status;
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    if (status >= 200 && status < 300 && payload !== undefined) return payload;
    const said = `contacts_sink.rolodex: ${op} answered ${status}.`;
    if (status === 401 || status === 403) throw new RolodexDenied(said);
    if (status === 404) throw new RolodexNotAccepted(said);
    if (status >= 400 && status < 500) throw new RolodexRefused(said);
    throw new RolodexFailed(said);
  };
}

const record = z.object({ contact: z.object({ id: z.string().min(1) }), created: z.boolean() });
const logged = z.object({ interaction: z.object({ id: z.string().min(1) }) });
const removed = z.object({ deleted: z.boolean() });
const ledgerSchema = z.object({
  /** Idempotency key → the Rolodex record it became, and whose it is. */
  records: z.record(z.string(), z.object({ id: z.string(), install: z.string(), contact: z.string() })),
  /** Idempotency keys of logged conversations. */
  logged: z.record(z.string(), z.object({ install: z.string(), contact: z.string() })),
});
type Ledger = z.infer<typeof ledgerSchema>;

function parse<T>(schema: z.ZodType<T>, payload: unknown, op: Op): T {
  const result = schema.safeParse(payload);
  if (!result.success) throw new RolodexFailed(`contacts_sink.rolodex: ${op} answered outside contacts-slot/1.`);
  return result.data;
}

const email = z.email();
const linkedin = /^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i;
const xHost = /^(?:www\.)?(?:x|twitter)\.com$/i;
const githubHost = /^(?:www\.)?github\.com$/i;

/** A phone number: digits with the usual separators and an optional leading +, 5 to 15 digits. */
function isPhone(value: string) {
  const digits = value.replace(/\D/g, '').length;
  return /^\+?[0-9][0-9 ().-]*[0-9]$/.test(value) && digits >= 5 && digits <= 15;
}

/** An https or http address with a host and no credentials, written without spaces. */
function webAddress(value: string, host?: RegExp) {
  if (/\s/.test(value)) return undefined;
  const address = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || url.username || url.password)
    return undefined;
  return host && !host.test(url.hostname) ? undefined : url;
}

/**
 * A handle Rolodex can match a person on, or nothing: a value that is not shaped like its kind is
 * guest text, and Rolodex keeps handles unlabelled. A LinkedIn value that is a web address but not a
 * linkedin.com profile goes as `other`.
 */
function handle({ kind, value }: UntrustedContact['handles'][number]) {
  if (kind === 'linkedin') {
    const url = webAddress(value, linkedin);
    if (url && !url.port && url.pathname.replace(/\/+$/, '')) return { kind, value };
    return webAddress(value) ? { kind: 'other' as const, value } : undefined;
  }
  if (kind === 'x')
    return /^@?[A-Za-z0-9_]{1,15}$/.test(value) || webAddress(value, xHost) ? { kind, value } : undefined;
  if (kind === 'github')
    return /^@?[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value) || webAddress(value, githubHost)
      ? { kind, value }
      : undefined;
  return webAddress(value) ? { kind, value } : undefined;
}

/**
 * The labelled summary: the person's own, then their networking account (PANT-2996, PANT-3325) under
 * Cardea's fixed labels. Rolodex's guest block has no networking fields, and every word here stays in
 * it, labelled untrusted.
 */
function guestSummary(u: UntrustedContact): string | undefined {
  const n = u.networking;
  const lines = [
    u.summary,
    n?.whatTheyDo && `What they do: ${n.whatTheyDo}`,
    n?.whoTheyServe && `Who they serve: ${n.whoTheyServe}`,
    n?.referralFit && `Referrals: ${n.referralFit}`,
  ].filter((line): line is string => typeof line === 'string' && line !== '');
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** What the other party gave, in Rolodex's labelled block; identifiers beside it. */
function contactOf(proposal: ContactProposal) {
  const { untrusted: u, trusted: t, cardeaContactId } = proposal;
  const summary = guestSummary(u);
  const guest = {
    ...(u.name ? { name: u.name } : {}),
    ...(u.org ? { org: u.org } : {}),
    ...(u.title ? { title: u.title } : {}),
    ...(summary ? { summary } : {}),
    ...(u.met?.where ? { met: { where: u.met.where } } : {}),
  };
  // Tags are Cardea's own words only: its id for the person, the level and the outcome it chose.
  const tags = ['cardea', `cardea:${cardeaContactId}`];
  if (t.level) tags.push(`cardea-level:${t.level}`);
  if (t.outcome) tags.push(`cardea-outcome:${t.outcome}`);
  return {
    emails: u.emails.filter((value) => email.safeParse(value).success),
    phones: u.phones.filter(isPhone),
    handles: u.handles.flatMap((h) => handle(h) ?? []),
    tags,
    untrusted: guest,
  };
}

function sourceOf(source: ContactProposal['source'], cardeaContactId: string, suffix = '') {
  return {
    system: source.system,
    install: source.install,
    agent: source.receptionist,
    kind: source.kind,
    // One conversation can meet several people; each is its own record.
    ref: `${source.ref}:${cardeaContactId}${suffix}`,
    at: source.at,
    ...(source.link ? { link: source.link } : {}),
  };
}

export function createRolodexSink(options: RolodexSinkOptions): ContactsSink {
  const call = client(options);
  let queue: Promise<unknown> = Promise.resolve();
  // One ledger write at a time; a failed step leaves the ledger as it was.
  const serial = <T>(step: () => Promise<T>): Promise<T> => {
    const next = queue.then(step, step);
    queue = next.catch(() => undefined);
    return next;
  };
  const read = async (): Promise<Ledger> => {
    const raw = await options.storage.get(LEDGER_KEY);
    if (raw === undefined) return { records: {}, logged: {} };
    const parsed = ledgerSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { records: {}, logged: {} };
  };
  const write = (ledger: Ledger) => options.storage.set(LEDGER_KEY, JSON.stringify(ledger));

  return {
    propose: (proposal) =>
      serial(async () => {
        const key = idempotencyKey(proposal.source, proposal.cardeaContactId);
        const answer = parse(
          record,
          await call('upsert', {
            source: sourceOf(proposal.source, proposal.cardeaContactId),
            contact: contactOf(proposal),
          }),
          'upsert',
        );
        const ledger = await read();
        const known = ledger.records[key];
        ledger.records[key] = {
          id: answer.contact.id,
          install: proposal.source.install,
          contact: proposal.cardeaContactId,
        };
        await write(ledger);
        if (answer.created) return { status: 'created', id: answer.contact.id };
        return { status: known?.id === answer.contact.id ? 'unchanged' : 'updated', id: answer.contact.id };
      }),

    log: (interaction: ContactInteraction) =>
      serial(async () => {
        const key = idempotencyKey(interaction.source, interaction.cardeaContactId);
        const ledger = await read();
        if (ledger.logged[key]) return { status: 'unchanged' };
        const offered = Object.values(ledger.records).filter(
          (r) => r.install === interaction.source.install && r.contact === interaction.cardeaContactId,
        );
        const contactId = offered.at(-1)?.id;
        if (!contactId) throw new RolodexUnknownContact('contacts_sink.rolodex: this person was not offered yet.');
        // `interaction.untrusted.summary` stays home: Rolodex 1.3 keeps a conversation's summary as plain
        // text, and guest-derived words must not reach it unlabelled. The person's own summary goes in the
        // labelled block with `propose`.
        const { source, trusted } = interaction;
        parse(
          logged,
          await call('log', {
            source: sourceOf(source, interaction.cardeaContactId, ':log'),
            interaction: {
              contactId,
              at: source.at,
              channel: source.kind,
              summary: `A ${source.kind} through Cardea${trusted.outcome ? `; outcome: ${trusted.outcome}` : ''}.`,
              ...(trusted.followUpAt ? { followUpAt: trusted.followUpAt } : {}),
            },
          }),
          'log',
        );
        ledger.logged[key] = { install: source.install, contact: interaction.cardeaContactId };
        await write(ledger);
        return { status: 'logged' };
      }),

    forget: (target: ForgetTarget) =>
      serial(async () => {
        const ledger = await read();
        const mine = (r: { install: string; contact: string }) =>
          r.install === target.install && r.contact === target.cardeaContactId;
        const ids = new Set(
          Object.values(ledger.records)
            .filter(mine)
            .map((r) => r.id),
        );
        let gone = 0;
        let failed = 0;
        for (const id of ids) {
          // Rolodex keeps one card per person, so another contact Cardea offered may share this card. It
          // stays theirs: only this contact's claim on it goes.
          const shared = Object.values(ledger.records).some((r) => r.id === id && !mine(r));
          try {
            if (!shared) parse(removed, await call('delete', { id }), 'delete');
            gone += 1;
          } catch (error) {
            // Already gone from Rolodex is what forget asked for.
            if (error instanceof RolodexNotAccepted) gone += 1;
            else {
              failed += 1;
              continue;
            }
          }
          for (const [key, r] of Object.entries(ledger.records)) if (r.id === id && mine(r)) delete ledger.records[key];
        }
        if (failed === 0) {
          for (const [key, r] of Object.entries(ledger.logged)) if (mine(r)) delete ledger.logged[key];
        }
        await write(ledger);
        return { removed: gone, failed };
      }),
  };
}

const MODE = 'mode';
const URL_FIELD = 'url';
const SCOPE = 'scope';

export const contactsSinkRolodex: AdapterDescriptor<typeof CONTACTS_SINK_CAPABILITY> = {
  descriptorVersion: 1,
  id: ROLODEX_SINK_ID,
  capability: CONTACTS_SINK_CAPABILITY,
  title: 'Rolodex',
  summary:
    'Offers the people a receptionist meets to your Rolodex contact book, where you accept or reject each one. Directly, or through Pantheon.',
  firstParty: true,
  needsStorage: true,
  settingsVersion: 1,
  settingsSchema: rolodexSettingsSchema,
  secrets: [
    {
      name: ROLODEX_SERVICE_TOKEN,
      purpose: 'Sign requests to rolodex serve as this install',
      required: false,
      receptionistOnly: true,
    },
    {
      name: ROLODEX_CALLER_TOKEN,
      purpose: 'Send contacts through Pantheon core-api as this install',
      required: false,
      receptionistOnly: true,
    },
  ],
  wizardSteps: [
    {
      id: 'contacts-sink-rolodex',
      title: 'Rolodex',
      help: 'Choose serve to talk to rolodex serve directly, or pantheon to go through core-api. Each person is offered for review in Rolodex; nothing is added until you accept it there.',
      fields: [
        { name: MODE, label: 'How Cardea reaches Rolodex', kind: 'choice', required: true, choices: ROLODEX_MODES },
        { name: URL_FIELD, label: 'Address (https://…)', kind: 'text', required: true },
      ],
      check(answers) {
        const url = answers[URL_FIELD];
        if (typeof url === 'string' && !endpoint.safeParse(url).success) {
          return 'Use an https address, or http to this machine only.';
        }
        return undefined;
      },
    },
    {
      id: 'contacts-sink-rolodex-serve',
      title: 'Rolodex token',
      help: 'The token and scope your Rolodex callers file gives this install (client:<install>). It is kept in Cardea’s secret store and never shown again.',
      when: (answers) => answers[MODE] === 'serve',
      fields: [
        { name: SCOPE, label: 'Scope (client:<install>)', kind: 'text', required: true },
        { name: ROLODEX_SERVICE_TOKEN, label: 'Rolodex token', kind: 'secret', required: true },
      ],
      check(answers) {
        const scope = answers[SCOPE];
        if (typeof scope === 'string' && !rolodexSettingsSchema.shape.scope.safeParse(scope).success) {
          return 'A scope looks like client:<install>.';
        }
        return undefined;
      },
    },
    {
      id: 'contacts-sink-rolodex-pantheon',
      title: 'Pantheon caller token',
      help: 'The caller token Pantheon issued for this install. It is kept in Cardea’s secret store and never shown again.',
      when: (answers) => answers[MODE] === 'pantheon',
      fields: [{ name: ROLODEX_CALLER_TOKEN, label: 'Pantheon caller token', kind: 'secret', required: true }],
    },
  ],
  async doctor(ctx) {
    const serve = await ctx.hasSecret(ROLODEX_SERVICE_TOKEN);
    const pantheon = await ctx.hasSecret(ROLODEX_CALLER_TOKEN);
    if (!serve && !pantheon) {
      return [
        {
          level: 'fail',
          message: 'contacts_sink.rolodex: no Rolodex token is set.',
          fix: 'Run the setup wizard again and enter the token for this install.',
        },
      ];
    }
    return [{ level: 'ok', message: 'contacts_sink.rolodex: a Rolodex token is set.' }];
  },
  async create(scope, raw) {
    const settings = rolodexSettingsSchema.parse(raw);
    const name = settings.mode === 'serve' ? ROLODEX_SERVICE_TOKEN : ROLODEX_CALLER_TOKEN;
    const token = await scope.secrets.get(name);
    if (!token) throw new Error(`contacts_sink.rolodex: ${name} is not set.`);
    if (!scope.storage) throw new Error('contacts_sink.rolodex: no storage for its ledger.');
    return createRolodexSink({ settings, token, storage: scope.storage });
  },
};
