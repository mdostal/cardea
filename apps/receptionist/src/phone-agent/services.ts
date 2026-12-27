// The functions behind the `phone_agent.*` operations (s28-phone-agent, proposed D139): what runs once a person
// approved a publish or a remove (D41), and what `show` reads. They open the home, find the adapter the receptionist
// chose for `phone_agent`, and hand it to publish.ts. No provider is named here.

import { isPhoneAgentInstance, PHONE_AGENT_CAPABILITY, type PhoneAgentInstance } from '../contracts/phone-agent.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { publicKnowledgeFor } from '../knowledge/public-knowledge.js';
import { byNumber } from '../phone/lines.js';
import { PUBLIC_BASE_URL_KEY, readInstallSetting } from '../phone/stored.js';
import { createRouteBindings } from '../public/binding.js';
import { settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import {
  MONITOR_CANNOT_STEP_IN,
  PhoneAgentRefusal,
  type PhoneAgentTarget,
  type PublishResult,
  publishPhoneAgent,
  type RemoveResult,
  removePhoneAgent,
} from './publish.js';
import { readPublished } from './store.js';

/** How long one publish or remove may take at the provider, all requests together. */
const PROVIDER_BUDGET_MS = 60_000;
/** How long listing the voices and numbers may take, both together. */
const LIST_BUDGET_MS = 15_000;

export interface PhoneAgentShown {
  readonly adapter: string | null;
  readonly published: {
    readonly adapter: string;
    readonly agentId: string;
    readonly number: string | null;
    readonly publishedAt: string;
  } | null;
  readonly price: { readonly centsPerMinute: number; readonly source: string } | null;
  readonly setup: string | null;
  readonly monitor: string;
}

/** The voices and numbers in the chosen provider account, for the page that sets the agent up (PANT-3646). */
export interface PhoneAgentChoices {
  readonly adapter: string | null;
  readonly voiceId: string | null;
  readonly number: string | null;
  readonly voices: readonly { readonly id: string; readonly name: string }[];
  readonly numbers: readonly { readonly number: string; readonly taken: boolean }[];
  /** Why the lists are empty: no phone agent chosen, no key yet, or the provider said no. */
  readonly reason: string | null;
}

export type PhoneAgentOutcome<T> = ({ ok: true } & T) | { ok: false; reason: string };

export interface PhoneAgentServices {
  show(home: HomePath, slug: Slug): Promise<PhoneAgentShown>;
  /** The voices and numbers the chosen provider account has. Reads the provider; changes nothing. */
  choices(home: HomePath, slug: Slug): Promise<PhoneAgentChoices>;
  publish(home: HomePath, slug: Slug): Promise<PhoneAgentOutcome<PublishResult & { adapter: string }>>;
  /** Removes what is published, with the adapter chosen now, or says what is left at the provider. */
  remove(home: HomePath, slug: Slug): Promise<PhoneAgentOutcome<RemoveResult>>;
  /** Republishes when the spec changed; never a first publish. For the running service. */
  refresh(home: HomePath, slug: Slug): Promise<PhoneAgentOutcome<PublishResult> | undefined>;
}

export interface PhoneAgentServicesDeps {
  open(home: HomePath): HomeRuntime;
  now?: () => Date;
}

/** The chosen phone agent of one receptionist, or why there is none. */
async function chosenInstance(
  runtime: HomeRuntime,
  slug: Slug,
): Promise<{ adapterId: string; instance: PhoneAgentInstance } | { reason: string }> {
  const resolved = await runtime.resolver.get(slug, PHONE_AGENT_CAPABILITY);
  if (!resolved.ok) return { reason: resolved.reason };
  if (!isPhoneAgentInstance(resolved.instance)) return { reason: `${resolved.adapterId} is not a phone agent` };
  return { adapterId: resolved.adapterId, instance: resolved.instance };
}

async function routeIdFor(home: HomePath, runtime: HomeRuntime, slug: Slug, adapterId: string) {
  const receptionist = await runtime.access.receptionist(slug);
  if (receptionist === undefined) return undefined;
  const system = await openSystemStore(home);
  try {
    return (await createRouteBindings(system).bindRoute({ receptionistId: receptionist.id }, adapterId)).routeId;
  } finally {
    await system.close();
  }
}

async function targetFor(
  home: HomePath,
  runtime: HomeRuntime,
  slug: Slug,
  store: ReceptionistStore,
  chosen: { adapterId: string; instance: PhoneAgentInstance },
  now: () => Date,
): Promise<PhoneAgentTarget> {
  const config = await settingsConfigSource({ readSettings: async () => (await readSettings(store)).document }).load();
  // Public entries only, with the shared levels the receptionist is granted (D58): never memory or contacts.
  const entries = await publicKnowledgeFor(store).list();
  return {
    adapterId: chosen.adapterId,
    instance: chosen.instance,
    store,
    config,
    entries,
    publicBaseUrl: await readInstallSetting(home, PUBLIC_BASE_URL_KEY),
    routeId: await routeIdFor(home, runtime, slug, chosen.adapterId),
    numberTaken: async (number) => (await byNumber(home, number)) !== undefined,
    now,
  };
}

const failed = (error: unknown): { ok: false; reason: string } => ({
  ok: false,
  reason:
    error instanceof Error && error.message !== ''
      ? error.message
      : 'the phone agent service could not be reached; nothing was changed here',
});

export function createPhoneAgentServices(deps: PhoneAgentServicesDeps): PhoneAgentServices {
  const now = deps.now ?? (() => new Date());

  async function withReceptionist<T>(
    home: HomePath,
    slug: Slug,
    run: (runtime: HomeRuntime, store: ReceptionistStore) => Promise<T>,
  ): Promise<T> {
    const runtime = deps.open(home);
    try {
      const { store, close } = await openReceptionistFile(home, slug);
      try {
        return await run(runtime, store);
      } finally {
        await close();
      }
    } finally {
      await runtime.close();
    }
  }

  async function publishWith(home: HomePath, slug: Slug, onlyWhenChanged: boolean) {
    return withReceptionist(home, slug, async (runtime, store) => {
      const chosen = await chosenInstance(runtime, slug);
      if ('reason' in chosen) return { chosen: false as const, reason: chosen.reason, store };
      const target = await targetFor(home, runtime, slug, store, chosen, now);
      const result = await publishPhoneAgent(target, AbortSignal.timeout(PROVIDER_BUDGET_MS), { onlyWhenChanged });
      return { chosen: true as const, adapterId: chosen.adapterId, result };
    });
  }

  return {
    async show(home, slug) {
      return withReceptionist(home, slug, async (runtime, store) => {
        const chosen = await chosenInstance(runtime, slug);
        const stored = await readPublished(store);
        const instance = 'reason' in chosen ? undefined : chosen.instance;
        return {
          adapter: 'reason' in chosen ? null : chosen.adapterId,
          published:
            stored === undefined
              ? null
              : {
                  adapter: stored.adapterId,
                  agentId: stored.agent.agentId,
                  number: stored.number ?? null,
                  publishedAt: stored.publishedAt,
                },
          price: instance === undefined ? null : { ...instance.price },
          setup: instance === undefined ? null : instance.setup(),
          monitor: MONITOR_CANNOT_STEP_IN,
        };
      });
    },

    async choices(home, slug) {
      const none = { voiceId: null, number: null, voices: [], numbers: [] };
      try {
        return await withReceptionist(home, slug, async (runtime) => {
          const chosen = await chosenInstance(runtime, slug);
          if ('reason' in chosen) return { adapter: null, ...none, reason: chosen.reason };
          const { instance, adapterId } = chosen;
          const picked = {
            adapter: adapterId,
            voiceId: instance.options.voiceId ?? null,
            number: instance.options.number ?? null,
          };
          const signal = AbortSignal.timeout(LIST_BUDGET_MS);
          const checked = await instance.check(signal);
          if (!checked.ok) return { ...none, ...picked, reason: checked.reason };
          const [voices, numbers] = await Promise.all([instance.voices(signal), instance.numbers(signal)]);
          const taken = await Promise.all(numbers.map(async (n) => (await byNumber(home, n.number)) !== undefined));
          return {
            ...picked,
            voices: voices.map(({ id, name }) => ({ id, name })),
            numbers: numbers.map(({ number }, at) => ({ number, taken: taken[at] === true })),
            reason: null,
          };
        });
      } catch (error) {
        return { adapter: null, ...none, reason: failed(error).reason };
      }
    },

    async publish(home, slug) {
      try {
        const outcome = await publishWith(home, slug, false);
        if (!outcome.chosen) {
          return {
            ok: false,
            reason: `${slug} has no phone agent chosen (${outcome.reason}). Choose one with cardea settings adapter ${slug} phone_agent <adapter>.`,
          };
        }
        return { ok: true, adapter: outcome.adapterId, ...outcome.result };
      } catch (error) {
        return failed(error);
      }
    },

    async remove(home, slug) {
      try {
        return await withReceptionist(home, slug, async (runtime, store) => {
          const chosen = await chosenInstance(runtime, slug);
          const stored = await readPublished(store);
          // Only the adapter that published it can delete it; another one (or none) reports what is left.
          const instance = 'reason' in chosen || chosen.adapterId !== stored?.adapterId ? undefined : chosen.instance;
          const result = await removePhoneAgent(store, instance, AbortSignal.timeout(PROVIDER_BUDGET_MS));
          return { ok: true as const, ...result };
        });
      } catch (error) {
        return failed(error);
      }
    },

    async refresh(home, slug) {
      try {
        const known = await withReceptionist(home, slug, async (_runtime, store) => readPublished(store));
        if (known === undefined) return undefined;
        const outcome = await publishWith(home, slug, true);
        if (!outcome.chosen) return undefined;
        return { ok: true, ...outcome.result };
      } catch (error) {
        if (error instanceof PhoneAgentRefusal) return { ok: false, reason: error.message };
        return failed(error);
      }
    },
  };
}
