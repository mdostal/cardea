// The value sweep (s21-value-rating, PANT-3402): every 30 seconds, rate new bookings and mail threads of
// each ready receptionist, and rate again when a new fact is known (a brief that arrived late). Each new
// rating goes to the operator's stream as `value.rated`, never to a guest-facing surface.
import type { LlmAdapter } from '@cardea/conversation';
import { allowedAssistants } from '../assistants/model.js';
import { readRole } from '../assistants/store.js';
import type { Crm } from '../contracts/crm.js';
import type { ConversationEventBus } from '../events/bus.js';
import { contactLevelOf } from '../handover/store.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import { decideOutcomes } from '../value/outcomes.js';
import { readValuePolicy } from '../value/policy-store.js';
import { sweepValue } from '../value/service.js';
import type { StoredRating } from '../value/store.js';
import { withReceptionistFile } from './meetings-access.js';

/** The `value.rated` event for a stored rating: ids, enums and numbers only. */
export function valueEvent(scopeId: string, r: StoredRating) {
  return {
    scopeId,
    type: 'value.rated' as const,
    audience: 'operator_only' as const,
    data: {
      itemKind: r.item.kind,
      channel: r.item.channel,
      itemId: r.item.id,
      version: r.version,
      score: r.score,
      band: r.band,
      thin: r.thin,
      hold: r.hold,
      kind: r.kind,
      redFlags: r.redFlags.length,
    },
  };
}

export function startValue(opts: {
  home: HomePath;
  slugs: Slug[];
  bus: Pick<ConversationEventBus, 'publishValue'>;
  /** The receptionist's own model and CRM (s21-crm-gigradar), opened for one sweep; `close` ends them. */
  model: (slug: Slug) => Promise<{ llm: LlmAdapter | undefined; crm?: Crm | undefined; close: () => Promise<void> }>;
  warn: (slug: Slug) => void;
  /** Tells the operator about a suggestion that waits for them (push kind `approval`, its id only, D92). */
  ask?: (slug: Slug, suggestionId: string) => void;
  /**
   * Tells the operator about an operator or together call assigned at once under `assign_and_tell`
   * (s21-autonomy-ladder): push kind `booking`, the suggestion's id only. They can change or drop it until the
   * call starts.
   */
  tell?: (slug: Slug, suggestionId: string) => void;
  intervalMs?: number;
}) {
  let closed = false;
  let pending: Promise<void> | undefined;
  async function run() {
    for (const slug of opts.slugs) {
      if (closed) return;
      let close = async () => {};
      try {
        const model = await opts.model(slug);
        close = model.close;
        // The operator's points and bands (s21-value-policy, D117), read once per receptionist per sweep.
        const { policy } = await readValuePolicy(opts.home);
        await withReceptionistFile(opts.home, slug, async (store) => {
          await sweepValue(store, {
            scoring: policy,
            llm: model.llm,
            crm: model.crm,
            async roleOf(role) {
              const found = await readRole(opts.home, role);
              return found && { audience: found.pairing.audience, assistants: allowedAssistants(found.pairing) };
            },
            levelOf: (contactId) => contactLevelOf(store, contactId),
            onRated: (rating) => {
              try {
                opts.bus.publishValue(valueEvent(slug, rating));
              } catch {
                // An id the stream cannot carry stays in the store; the operations still show it.
              }
            },
          });
          // Then the outcome of each rating under the policy, install-wide limits included.
          // Each new one becomes a suggestion (s21-suggest-confirm); one that waits is pushed by id only.
          await decideOutcomes(opts.home, slug, store, undefined, {
            ask: (suggestion) => {
              try {
                opts.ask?.(slug, suggestion.id);
              } catch {
                // A push that fails leaves the suggestion in the list.
              }
            },
            tell: (suggestion) => {
              try {
                opts.tell?.(slug, suggestion.id);
              } catch {
                // A notice that fails leaves the assignment in the list of auto ones.
              }
            },
          });
        });
      } catch {
        opts.warn(slug);
      } finally {
        await close().catch(() => {});
      }
    }
  }
  function tick() {
    pending ??= run().finally(() => {
      pending = undefined;
    });
  }
  const timer = setInterval(tick, opts.intervalMs ?? 30000);
  timer.unref();
  tick();
  return {
    async stop() {
      closed = true;
      clearInterval(timer);
      await pending;
    },
  };
}
