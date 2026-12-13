// Finishes a receptionist's phone setup (s1-wizard-e2e): the staged effects of wizard/actions.ts
// over one opened home, with the result kept in the receptionist's own file. Setup calls it right
// after apply; `cardea settings wizard <slug> phone` calls it again, from what was kept, when the
// first run could not finish. Either way a number is bought at most once.
import type { NumbersAdapter } from '../contracts/numbers.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import type { ChangeBy } from '../operations/types.js';
import { createRouteBindings } from '../public/binding.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { runPhoneEffects } from '../wizard/actions.js';
import type { PhoneIntent } from '../wizard/steps/phone.js';
import { readPhoneSetup, writePhoneSetup } from './setup-state.js';

export interface PhoneSetupCore {
  /** Opens a home with its resolver over stored settings; supplied by the composition root. */
  open(home: HomePath): HomeRuntime;
  /** Merges `patch` into the settings of the adapter a receptionist has for `capability`. */
  patchAdapter(
    home: HomePath,
    input: { slug: Slug; capability: string; patch: Record<string, unknown> },
    by: ChangeBy,
  ): Promise<void>;
}

export interface PhoneSetupOutcome {
  /** `none`: this receptionist has no phone path to set up. */
  state: 'ready' | 'pending' | 'none';
  lines: string[];
  /** Why it is pending. */
  reason?: string;
}

export interface PhoneSetup {
  /** Keeps `intent` as pending without touching the carrier, for a run that may not carry it out. */
  defer(home: HomePath, slug: Slug, intent: PhoneIntent, reason: string): Promise<void>;
  /** Runs the effects for `intent`, or for the intent kept from an earlier run when none is given. */
  finish(home: HomePath, slug: Slug, by: ChangeBy, intent?: PhoneIntent): Promise<PhoneSetupOutcome>;
}

export function createPhoneSetup(core: PhoneSetupCore): PhoneSetup {
  return {
    async defer(home, slug, intent, reason) {
      const system = await openSystemStore(home);
      const stores = new ReceptionistStores(home, system);
      try {
        await writePhoneSetup(await stores.get(slug), { status: 'pending', intent, reason });
      } finally {
        await stores.closeAll();
        await system.close();
      }
    },
    async finish(home, slug, by, given) {
      const system = await openSystemStore(home);
      const stores = new ReceptionistStores(home, system);
      const runtime = core.open(home);
      try {
        const row = await system.getReceptionist(slug);
        if (row === undefined)
          return { state: 'none', lines: [`no receptionist ${slug}; check cardea receptionist list`] };
        const store = await stores.get(slug);
        const intent = given ?? (await readPhoneSetup(store))?.intent;
        if (intent === undefined) {
          return {
            state: 'none',
            lines: [`${slug} has no phone path to set up; run the setup wizard and answer yes to a phone number.`],
          };
        }
        const numbers = await runtime.resolver.get(slug, 'numbers');
        const settings = ((await runtime.choose(slug, 'numbers'))?.settings ?? {}) as Record<string, unknown>;
        const result = await runPhoneEffects(
          {
            ...(numbers.ok ? { numbers: numbers.instance as NumbersAdapter } : {}),
            stored: {
              ...(typeof settings.numberId === 'string' ? { numberId: settings.numberId } : {}),
              ...(typeof settings.e164 === 'string' ? { e164: settings.e164 } : {}),
            },
            receptionistId: row.id,
            bindings: createRouteBindings(system),
            install: {
              get: async (key) => (await system.installSettings())[key],
              async set(key, value) {
                await system.setInstallSetting(key, value, { surface: by.via });
              },
            },
            async saveNumber(number) {
              await core.patchAdapter(
                home,
                { slug, capability: 'numbers', patch: { numberId: number.numberId, e164: number.e164 } },
                by,
              );
              await core.patchAdapter(home, { slug, capability: 'channel', patch: { numberE164: number.e164 } }, by);
            },
          },
          intent,
        );
        await writePhoneSetup(
          store,
          result.ok ? { status: 'ready', intent } : { status: 'pending', intent, reason: result.reason },
        );
        return result.ok
          ? { state: 'ready', lines: result.lines }
          : { state: 'pending', lines: result.lines, reason: result.reason };
      } finally {
        await runtime.close();
        await stores.closeAll();
        await system.close();
      }
    },
  };
}
