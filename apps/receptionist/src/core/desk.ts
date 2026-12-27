// The install desk's shared LinkedIn intake (S13.17, PANT-3240, D103): the services behind the
// `desk.connection.*`, `desk.intake`, `desk.paste` and `desk.item.show` operations.
//
// The connection is the install's own binding with its own signing key (in the `_install` secret scope),
// separate from any receptionist's DM bridge. While it is enrolled, the per-receptionist LinkedIn intake
// refuses, so one LinkedIn account is never registered twice. A signed arrival is checked for its
// signature over the connection id and the whole message, and for freshness, before it is admitted;
// a repeat of the same item id is the first item again, whatever its timestamp.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { LlmAdapter, Secret } from '@cardea/conversation';
import { normaliseProfile, type Paste } from '../adapters/channel/linkedin-paste.js';
import { classifyArrival } from '../desk/classify.js';
import {
  activeDeskConnection,
  createDeskRouter,
  type DeskConnection,
  DeskRefusal,
  type DeskResult,
  type DeskScreenResolution,
  drainDeskConnection,
  enrollDeskConnection,
  readDeskItem,
  type StagedArrival,
} from '../desk/intake.js';
import { readDeskRules } from '../desk/store.js';
import type { HomePath } from '../home/resolve.js';
import { RefusedOperationError } from '../operations/registry.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug } from '../store/slug.js';
import { createTriage } from '../triage/triage.js';
import { SCAM_SIGNALS } from '../triage/types.js';
import type { linkedinService } from './linkedin.js';
import type { AdapterMechanism } from './main.js';

export const DESK_LINKEDIN = 'channel.desk-linkedin';
export const DESK_SIGNING_KEY = 'SIGNING_KEY';
/** The desk connection's own key: install-wide, never a receptionist's. */
export const deskBridge = {
  id: DESK_LINKEDIN,
  secrets: [{ name: DESK_SIGNING_KEY, purpose: 'Authenticates the local LinkedIn desk reader.', required: true }],
} as const;
export const deskBridgeHelp =
  'Generate 32 random bytes as 64 lowercase hex digits. Give the same key only to the local LinkedIn reader of this install. The desk routes each message to one receptionist; replies wait for you to copy and send.';
const INSTALL = '_install';
const FRESH_SECONDS = 300;

export interface DeskSignedMessage {
  connection_id: string;
  source: 'linkedin';
  sender: string;
  name: string;
  text: string;
  id: string;
  timestamp: number;
  signature: string;
}

const validKey = (value: string) => /^[a-f0-9]{64}$/.test(value);

/** What a desk reader signs: the connection id and every field of the message, in this order. */
export function deskSigningPayload(message: Omit<DeskSignedMessage, 'signature'>): string {
  const { connection_id, source, sender, name, text, id, timestamp } = message;
  return JSON.stringify(['cardea.desk', connection_id, source, sender, name, text, id, timestamp]);
}

function signatureValid(message: DeskSignedMessage, key: string, nowSeconds: number): boolean {
  if (!validKey(key) || Math.abs(nowSeconds - message.timestamp) > FRESH_SECONDS) return false;
  const expected = createHmac('sha256', Buffer.from(key, 'hex')).update(deskSigningPayload(message)).digest();
  const actual = Buffer.from(message.signature, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A paste's submission id when the operator gives none: the same paste is the same submission. */
export function pasteSubmissionId(paste: Paste): string {
  return createHash('sha256')
    .update(JSON.stringify([paste.profile, paste.name, paste.text]))
    .digest('hex')
    .slice(0, 32);
}

type LinkedinService = ReturnType<typeof linkedinService>;

function slugOf(slug: string) {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

export function deskService(mechanism: AdapterMechanism, linkedin: LinkedinService) {
  function router(home: HomePath) {
    const runtime = mechanism.open(home);
    const model = async (): Promise<LlmAdapter | undefined> => {
      const rules = await readDeskRules(home);
      if (rules.default === null) return undefined;
      const resolved = await runtime.resolver.get(rules.default, 'llm');
      return resolved.ok ? (resolved.instance as LlmAdapter) : undefined;
    };
    const desk = createDeskRouter(home, {
      async facts(arrival) {
        // A LinkedIn handle is a claim: no mail domain is looked up and no assurance is granted.
        const triage = createTriage({
          domains: {
            id: 'desk',
            async registered() {
              return { kind: 'failed', reason: 'not_found' };
            },
          },
        });
        const decision = await triage.triage({
          channel: { id: DESK_LINKEDIN, kind: 'message' },
          thread: 'desk',
          from: { address: arrival.profile, displayName: arrival.name },
          body: arrival.text,
          receivedAt: new Date().toISOString(),
        });
        const flags = [...new Set(decision.signals.map((s) => s.signal))].sort();
        const suspect =
          decision.route === 'quarantine_scam' || flags.some((f) => (SCAM_SIGNALS as readonly string[]).includes(f));
        return { verdict: suspect ? 'suspect' : 'clear', flags };
      },
      async classify(text) {
        return classifyArrival(await model().catch(() => undefined), text);
      },
      async targetState(slug) {
        return (await runtime.access.receptionist(slug))?.state;
      },
      async targetType(slug) {
        const parsed = parseSlug(slug);
        if (!parsed.ok || !mechanism.stored || (await runtime.access.receptionist(slug)) === undefined)
          return undefined;
        const settings = mechanism.stored;
        const { type } = await readReceptionistFile(home, parsed.slug, (store) => settings.document(store));
        return typeof type === 'string' ? type : undefined;
      },
      async deliver(slug, arrival: StagedArrival, ref, source) {
        // Only LinkedIn has a held-reply channel here; a mail item waits until mail delivery is wired.
        if (source !== 'linkedin') throw new Error(`desk delivery for ${source} is not wired`);
        const reply = await linkedin.deliver(home, slugOf(slug), arrival, ref);
        return reply.id;
      },
      async drafts(slug) {
        // The desk's LinkedIn replies are drafts the operator sends by hand; one that only observes drafts none.
        const settings = mechanism.stored;
        if (!settings) return false;
        const doc = await readReceptionistFile(home, slugOf(slug), (store) => settings.document(store));
        const rules = doc.response_rules as { may_respond?: unknown } | undefined;
        return doc.level === 'responding' && rules?.may_respond === true;
      },
      draftFixed(slug, arrival, ref, text) {
        return linkedin.fixed(home, slugOf(slug), arrival, ref, text);
      },
      revoke(slug, replyId) {
        return linkedin.revoke(home, slugOf(slug), replyId);
      },
      quarantine(slug, arrival, ref) {
        return linkedin.quarantine(home, slugOf(slug), arrival, ref);
      },
    });
    return { desk, close: () => runtime.close() };
  }

  async function run<T>(home: HomePath, fn: (desk: ReturnType<typeof createDeskRouter>) => Promise<T>): Promise<T> {
    const opened = router(home);
    try {
      // Anything a crashed or stopped worker left pending goes first (S13.17: resume on restart).
      await opened.desk.resume();
      return await fn(opened.desk);
    } catch (error) {
      if (error instanceof DeskRefusal) throw new RefusedOperationError(error.message);
      if (error instanceof RefusedOperationError) throw error;
      throw new RefusedOperationError(
        'The desk kept this item and will finish it on the next arrival or restart. Check cardea doctor.',
      );
    } finally {
      await opened.close();
    }
  }

  async function signingKey(home: HomePath): Promise<string | undefined> {
    const runtime = mechanism.open(home);
    try {
      return (await runtime.access.secretsFor(INSTALL, deskBridge).get(DESK_SIGNING_KEY))?.reveal();
    } finally {
      await runtime.close();
    }
  }

  return {
    connection(home: HomePath, provider: 'linkedin' | 'call' = 'linkedin'): Promise<DeskConnection | undefined> {
      return activeDeskConnection(home, provider);
    },

    /**
     * Enrolls or drains the install's one call connection (S13.20). Its account is the receptionist on
     * the install line; it must be a ready receptionist here, and the approved rules need a default.
     */
    async configureCalls(home: HomePath, mode: 'connect' | 'disconnect', account: string | undefined) {
      if (mode === 'disconnect') return drainDeskConnection(home, undefined, 'call');
      const parsed = parseSlug(account ?? '');
      if (!parsed.ok) throw new RefusedOperationError('Name the receptionist on the install line as the account.');
      if ((await readDeskRules(home)).default === null)
        throw new RefusedOperationError('Approve desk rules with a default first: cardea desk rules set.');
      const runtime = mechanism.open(home);
      try {
        if ((await runtime.access.receptionist(parsed.slug))?.state !== 'ready')
          throw new RefusedOperationError('The line receptionist must be a ready receptionist of this install.');
      } finally {
        await runtime.close();
      }
      try {
        return await enrollDeskConnection(home, parsed.slug, undefined, 'call');
      } catch (error) {
        if (error instanceof DeskRefusal) throw new RefusedOperationError(error.message);
        throw error;
      }
    },

    /** Enrolls (with its new key) or drains the install's one LinkedIn connection. */
    async configure(home: HomePath, mode: 'connect' | 'disconnect', account: string, key: Secret | undefined) {
      const runtime = mechanism.open(home);
      try {
        const secrets = runtime.access.secretsFor(INSTALL, deskBridge);
        if (mode === 'disconnect') {
          const drained = await drainDeskConnection(home);
          await secrets.delete(DESK_SIGNING_KEY);
          return drained;
        }
        if (!key || !validKey(key.reveal())) throw new RefusedOperationError('Use 64 lowercase hex digits.');
        if ((await readDeskRules(home)).default === null)
          throw new RefusedOperationError('Approve desk rules with a default first: cardea desk rules set.');
        let connection: DeskConnection;
        try {
          connection = await enrollDeskConnection(home, account);
        } catch (error) {
          if (error instanceof DeskRefusal) throw new RefusedOperationError(error.message);
          throw error;
        }
        await secrets.set(DESK_SIGNING_KEY, key);
        return connection;
      } finally {
        await runtime.close();
      }
    },

    /** One signed arrival from the local reader. */
    async intake(home: HomePath, message: DeskSignedMessage, nowSeconds = Math.floor(Date.now() / 1000)) {
      const profile = normaliseProfile(message.sender);
      if (!profile) throw new RefusedOperationError('Expected a LinkedIn profile address.');
      const key = await signingKey(home);
      const connection = await activeDeskConnection(home);
      if (
        key === undefined ||
        connection === undefined ||
        connection.connectionId !== message.connection_id ||
        !signatureValid(message, key, nowSeconds)
      ) {
        throw new RefusedOperationError('Invalid, expired or unknown desk message.');
      }
      return run(home, (desk) =>
        desk.accept({
          connectionId: connection.connectionId,
          dedupeKey: `item:${message.id}`,
          profile,
          name: message.name,
          text: message.text,
        }),
      );
    },

    /** One message the operator pasted; retries with the same submission id are the same item. */
    async paste(home: HomePath, paste: Paste & { submission?: string }): Promise<DeskResult> {
      const profile = normaliseProfile(paste.profile);
      if (!profile) throw new RefusedOperationError('Expected a LinkedIn profile address.');
      const connection = await activeDeskConnection(home);
      if (connection === undefined)
        throw new RefusedOperationError('No LinkedIn desk connection is enrolled: cardea desk connection configure.');
      const submission = paste.submission ?? pasteSubmissionId({ ...paste, profile });
      return run(home, (desk) =>
        desk.accept({
          connectionId: connection.connectionId,
          dedupeKey: `paste:${submission}`,
          profile,
          name: paste.name,
          text: paste.text,
        }),
      );
    },

    item(home: HomePath, id: string) {
      return readDeskItem(home, id);
    },

    /** The operator's own check of a screened item (S13.18). */
    async resolve(home: HomePath, id: string, resolution: DeskScreenResolution) {
      await run(home, (desk) => desk.resolve(id, resolution));
      const found = await readDeskItem(home, id);
      if (!found) throw new RefusedOperationError('No such desk item.');
      return found;
    },
  };
}

export type DeskServices = ReturnType<typeof deskService>;
