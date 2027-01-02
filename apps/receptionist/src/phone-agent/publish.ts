// Publishing and removing one receptionist's phone agent (s28-phone-agent, proposed D139). Both are
// approval-required operations (D41); this module is what runs once a person approved them, and what keeps the
// published agent in step with the public facts afterwards. No provider is named here.
//
// - Publish writes the spec from public things only (brief.ts), creates the agent or updates the one there, puts it
//   on the number when one is set, and keeps the provider ids and a hash of the spec in the receptionist's own file.
// - A number one of the install's own phone channels answers is refused: a number is answered by a phone channel or
//   by a phone agent, never both.
// - Remove takes the agent off its number, deletes it at the provider and forgets it here. What the provider could
//   not be asked to do is said, so the operator can clear it by hand.
// - Refresh republishes when the spec changed (public facts, tone, opening line); it never publishes a first time.
import type { PublicEntry } from '@cardea/conversation/public';
import {
  PHONE_AGENT_ASK_ROUTE,
  PHONE_AGENT_ENDED_ROUTE,
  type PhoneAgentInstance,
  type RemovalReport,
} from '../contracts/phone-agent.js';
import type { ScreeningConfig } from '../contracts/screening.js';
import { publicRoutePath } from '../public/route-grammar.js';
import type { Store } from '../store/sqlite.js';
import { phoneAgentSpec, specHash } from './brief.js';
import { clearPublished, type PublishedRecord, readPublished, writePublished } from './store.js';

/** Said in every result, the docs and the call data: the monitor (D38) cannot reach a call another company runs. */
export const MONITOR_CANNOT_STEP_IN =
  "Cardea's safety monitor cannot step in on these calls: another company runs the agent, so Cardea cannot end, hand over or restart a call while it runs. Cardea's fixed rules are in the agent's instructions, and Cardea answers only its three questions.";

export class PhoneAgentRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhoneAgentRefusal';
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The public address the provider sends to: https, or plain http on this machine for a stand-in under test. */
export function usableAddress(address: string | undefined): address is string {
  if (address === undefined || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

export interface PhoneAgentTarget {
  readonly adapterId: string;
  readonly instance: PhoneAgentInstance;
  /** The receptionist's own open file: its settings' meta row and its public knowledge. */
  readonly store: Store;
  readonly config: ScreeningConfig;
  readonly entries: readonly PublicEntry[];
  readonly publicBaseUrl: string | undefined;
  /** The receptionist's own route id for this adapter on the public listener. */
  readonly routeId: string | undefined;
  /** Whether one of the install's phone channels answers this number. */
  numberTaken(number: string): Promise<boolean>;
  readonly now: () => Date;
}

export interface PublishResult {
  readonly agentId: string;
  readonly created: boolean;
  /** False when the spec was the same as the one published and nothing was sent. */
  readonly changed: boolean;
  readonly number?: string;
  readonly attached: boolean;
  readonly monitor: string;
}

function urls(target: PhoneAgentTarget): { askUrl: string; endedUrl: string } {
  if (!usableAddress(target.publicBaseUrl)) {
    throw new PhoneAgentRefusal(
      'Cardea has no public https address, so the agent could not reach it. Set one with cardea settings install set public_base_url, or choose the free fixed address with cardea public-address fixed and start Cardea, then publish again.',
    );
  }
  if (target.routeId === undefined) throw new PhoneAgentRefusal('the receptionist has no route for its phone agent.');
  const base = target.publicBaseUrl.replace(/\/+$/, '');
  return {
    askUrl: `${base}${publicRoutePath('http', target.routeId, PHONE_AGENT_ASK_ROUTE)}`,
    endedUrl: `${base}${publicRoutePath('http', target.routeId, PHONE_AGENT_ENDED_ROUTE)}`,
  };
}

function specOf(target: PhoneAgentTarget) {
  const { voiceId, maxCallSeconds, retentionDays } = target.instance.options;
  return phoneAgentSpec(target.config, target.entries, {
    ...(voiceId === undefined ? {} : { voiceId }),
    maxCallSeconds,
    retentionDays,
    ...urls(target),
  });
}

/** Creates or updates the agent, attaches it to its number, and keeps what was published. */
export async function publishPhoneAgent(
  target: PhoneAgentTarget,
  signal: AbortSignal,
  opts: { onlyWhenChanged?: boolean } = {},
): Promise<PublishResult> {
  const number = target.instance.options.number;
  if (number !== undefined && (await target.numberTaken(number))) {
    throw new PhoneAgentRefusal(
      `${number} is answered by one of this install's own phone channels. A number is answered by a phone channel or a phone agent, never both: choose another number in the phone agent's settings, or take the number off the phone channel first.`,
    );
  }
  const spec = specOf(target);
  const hash = specHash(spec);
  const stored = await readPublished(target.store);
  const existing = stored?.adapterId === target.adapterId ? stored : undefined;
  if (stored !== undefined && existing === undefined) {
    throw new PhoneAgentRefusal(
      `an agent published by ${stored.adapterId} is still recorded; remove it with cardea phone-agent remove first.`,
    );
  }
  const sameNumber = existing?.number === number;
  if (opts.onlyWhenChanged === true && existing !== undefined && existing.specHash === hash && sameNumber) {
    return {
      agentId: existing.agent.agentId,
      created: false,
      changed: false,
      ...(number === undefined ? {} : { number }),
      attached: number !== undefined,
      monitor: MONITOR_CANNOT_STEP_IN,
    };
  }
  const agent = await target.instance.publish(spec, existing?.agent, signal);
  // Kept before the number is touched, so an agent that exists at the provider is never forgotten here.
  const record: PublishedRecord = {
    adapterId: target.adapterId,
    agent,
    ...(existing?.number === undefined ? {} : { number: existing.number }),
    publishedAt: target.now().toISOString(),
    specHash: hash,
  };
  await writePublished(target.store, record);
  if (existing?.number !== undefined && existing.number !== number) {
    // The old number stops answering with the agent; if that fails it is said, and the record keeps the new one.
    await target.instance.detach(existing.number, signal);
  }
  let attached = false;
  if (number !== undefined) {
    await target.instance.attach(agent, number, signal);
    attached = true;
  }
  const { number: _old, ...rest } = record;
  await writePublished(target.store, { ...rest, ...(number === undefined ? {} : { number }) });
  return {
    agentId: agent.agentId,
    created: existing === undefined,
    changed: true,
    ...(number === undefined ? {} : { number }),
    attached,
    monitor: MONITOR_CANNOT_STEP_IN,
  };
}

export interface RemoveResult extends RemovalReport {
  readonly removed: boolean;
  readonly agentId?: string;
  readonly monitor: string;
}

/** Takes the agent off its number, deletes it at the provider and forgets it here. */
export async function removePhoneAgent(
  store: Store,
  instance: PhoneAgentInstance | undefined,
  signal: AbortSignal,
): Promise<RemoveResult> {
  const stored = await readPublished(store);
  if (stored === undefined) {
    return { removed: false, detached: true, deleted: true, left: [], monitor: MONITOR_CANNOT_STEP_IN };
  }
  const report: RemovalReport =
    instance === undefined
      ? {
          detached: stored.number === undefined,
          deleted: false,
          left: [
            ...(stored.number === undefined ? [] : [`the number ${stored.number} may still answer with the agent`]),
            `the agent ${stored.agent.agentId} at ${stored.adapterId}: its key is gone, so Cardea could not delete it`,
          ],
        }
      : await instance.remove(stored.agent, stored.number, signal);
  // Forgotten here either way: requests from it get the 404 from now on, so nothing more is stored.
  await clearPublished(store);
  return { removed: true, agentId: stored.agent.agentId, ...report, monitor: MONITOR_CANNOT_STEP_IN };
}

/** What is published now, for `phone-agent show`. */
export async function shownPhoneAgent(store: Store): Promise<PublishedRecord | undefined> {
  return readPublished(store);
}
