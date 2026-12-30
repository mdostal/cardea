// What `cardea start` does for the phone path once the listeners are up (s1-wizard-e2e, D45). For
// every ready receptionist whose settings name the phone channel it makes sure the number's voice
// webhook points at this install's public address. When the install uses a quick tunnel, it starts
// the tunnel to the public listener first, stores the address it was given as `public_base_url`
// and binds again whenever the tunnel reports a new one. While the service runs, `line-keeper.ts` checks
// that address every minute and repairs what it can (PANT-3652). A receptionist that joins meetings through the
// hosted bot, or that other agents talk to, needs that address too, with or without a phone.
//
// The model of each of them, where it is a server on this machine, is loaded now, so the first caller
// does not wait for it.
//
// A receptionist whose number cannot be bound does not stop the service: the failure is logged with
// the command that retries it, and the other receptionists still start. No number, address or
// credential is logged.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmAdapter } from '@cardea/conversation';
import { A2A_CHANNEL_ID } from '../adapters/channel/a2a/settings.js';
import { MEET_HOSTED_ID } from '../adapters/channel/meet-hosted/settings.js';
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import { warmForCalls } from '../adapters/llm/latency.js';
import { roleAudienceOf } from '../assistants/audience.js';
import { type NumbersAdapter, NumbersError } from '../contracts/numbers.js';
import type { StartHook, StartHookContext } from '../core/start-hooks.js';
import type { HomePath } from '../home/resolve.js';
import { tailscaleHere } from '../operator-address/service.js';
import { meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { numbersRefusal } from '../settings/standing.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { ReceptionistRow } from '../store/system-store.js';
import { ensureBinary } from '../tunnel/binary.js';
import { checkReachable } from '../tunnel/check.js';
import { cloudflaredProvider } from '../tunnel/cloudflared.js';
import { listenerAt, type TunnelProvider } from '../tunnel/port.js';
import { tailscaleFunnelProvider } from '../tunnel/tailscale-funnel.js';
import { bindPhoneNumber, voiceWebhookUrl } from './bind.js';
import { createLineKeeper, type LineKeeper, type LineKeeperDeps } from './line-keeper.js';
import { byNumber, lines, markBound, type PhoneEntry } from './lines.js';
import { followNameLookup } from './name-lookup.js';
import { PUBLIC_BASE_URL_KEY } from './stored.js';
import { checkUnseen } from './unseen.js';

/** How often the phone company is asked whether it looks up callers' names. */
const NAMES_EVERY_MS = 86_400_000;

/** The install setting that names how this install gets its public address. */
export const TUNNEL_PROVIDER_KEY = 'tunnel.provider';

/** The address each home's quick tunnel has now, while this process holds it open. */
const tunnels = new Map<HomePath, string>();

/** The quick tunnel's address, or undefined when this process runs none: the stored one is from an earlier start. */
export const tunnelAddress = (home: HomePath): string | undefined => tunnels.get(home);

export interface PhoneStartHookDeps {
  /** The quick-tunnel provider for a home, its pinned binary in place. Test seam; production downloads and checks it. */
  cloudflared?(home: HomePath): Promise<TunnelProvider>;
  /** The fixed free address of a home. Test seam; production runs the Tailscale client of this machine. */
  tailscale?(home: HomePath): Promise<TunnelProvider>;
  /** Test seams of the check that runs every minute. */
  keeper?: Partial<Pick<LineKeeperDeps, 'answers' | 'now' | 'later'>>;
}

async function pinnedCloudflared(home: HomePath): Promise<TunnelProvider> {
  const binary = await ensureBinary({ platform: process.platform, arch: process.arch, home });
  const workDir = join(home, 'tools', 'cloudflared', 'run');
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  return cloudflaredProvider({ binary: binary.path, workDir });
}

/** The command that finishes or repeats a receptionist's phone setup. */
export function phoneSetupCommand(slug: string): string {
  return `cardea settings wizard ${slug} phone`;
}

/**
 * True for a receptionist that something other than a carrier reaches at the public address: the hosted
 * meeting bot, which sends what it hears there, or the agents of `channel.a2a`.
 */
async function reachedWithoutPhone(home: HomePath, slug: ReceptionistRow['slug']): Promise<boolean> {
  try {
    const { document } = await readReceptionistFile(home, slug, readSettings);
    return (
      meetingsOf(document).joiners.some(({ id }) => id === MEET_HOSTED_ID) ||
      (document.channels ?? []).some(({ id }) => id === A2A_CHANNEL_ID)
    );
  } catch {
    // Settings that cannot be read are doctor's to report.
    return false;
  }
}

export function phoneStartHook(deps: PhoneStartHookDeps = {}): StartHook {
  let keeper: LineKeeper | undefined;
  let tunnelHome: HomePath | undefined;
  let closing = new AbortController();
  return {
    name: 'phone',
    async start(ctx: StartHookContext) {
      const { runtime, bindings, install, log } = ctx;
      if (runtime === undefined || bindings === undefined || install === undefined || ctx.publicUrl === undefined) {
        return;
      }
      const phones: ReceptionistRow[] = [];
      let reached = false;
      for (const row of await runtime.access.receptionists()) {
        if (row.state !== 'ready') continue;
        const channel = await runtime.choose(row.slug, 'channel');
        if (
          channel?.adapterId === PHONE_TWILIO_ID ||
          channel?.adapterId === 'channel.phone-plivo' ||
          channel?.adapterId === 'channel.phone-signalwire' ||
          channel?.adapterId === 'channel.phone-telnyx' ||
          channel?.adapterId === 'channel.phone-bandwidth' ||
          channel?.adapterId === 'channel.phone-sinch'
        ) {
          const line = channel.settings as { acceptFrom?: string; numberE164?: string } | undefined;
          // Shared destinations are reached through the owner's binding.
          if (!line?.acceptFrom || line.numberE164) phones.push(row);
        }
        reached ||= await reachedWithoutPhone(ctx.home, row.slug);
      }
      if (phones.length === 0 && !reached) return;

      closing = new AbortController();
      const { signal } = closing;
      const warmModel = async (slug: ReceptionistRow['slug']): Promise<void> => {
        try {
          const llm = await runtime.resolver.get(slug, 'llm');
          // A model that is not set up is doctor's to report.
          if (!llm.ok) return;
          // A model on this machine is loaded, then timed with one more short call (s11-where-it-runs):
          // one too slow for a live call is said here, before a caller waits through it.
          await warmForCalls(llm.instance as LlmAdapter, {
            receptionist: slug,
            signal,
            warn: (fields, message) => log.warn(fields, message),
          });
        } catch (error) {
          if (!signal.aborted) {
            log.warn({ err: error, receptionist: slug }, 'the model could not be loaded ahead of the first call');
          }
        }
      };
      // Not awaited: loading takes seconds, and a call that arrives meanwhile is still answered.
      for (const { slug } of phones) void warmModel(slug);

      /** At start and once a day: whether the name lookup was changed on the phone company's own page (PANT-4168). */
      const watchNames = async (): Promise<void> => {
        for (const { slug } of phones) {
          const held = (await lines(ctx.home)).filter((line) => line.account === slug);
          if (held.length === 0) continue;
          const numbers = await runtime.resolver.get(slug, 'numbers');
          if (!numbers.ok) continue;
          const adapter = numbers.instance as NumbersAdapter;
          for (const line of held) {
            if (signal.aborted) return;
            if (line.carrier !== numbers.adapterId) continue;
            try {
              const on = await followNameLookup(ctx.home, adapter, line);
              if (on === undefined) continue;
              log.info(
                { receptionist: line.target, on },
                'the name lookup was changed at the phone company; taken over',
              );
            } catch (error) {
              log.warn({ err: error, receptionist: line.target }, 'the phone company did not say if it looks up names');
            }
          }
        }
      };
      const lookAtNames = () =>
        void watchNames().catch((error) => log.warn({ err: error }, 'the name lookup of the numbers was not checked'));
      lookAtNames();
      const daily = setInterval(lookAtNames, NAMES_EVERY_MS);
      daily.unref();
      signal.addEventListener('abort', () => clearInterval(daily), { once: true });

      /** False when a number that takes calls did not get the address. */
      const bindHeld = async (slug: Slug, held: readonly PhoneEntry[], publicBaseUrl: string): Promise<boolean> => {
        const numbers = await runtime.resolver.get(slug, 'numbers');
        let all = true;
        for (const line of held) {
          // A phone number is a public line, never pointed at an inside role (PANT-3339).
          const inside =
            line.target === null ||
            (await roleAudienceOf(ctx.home, line.target).catch(() => 'outside' as const)) === 'inside';
          if (inside) {
            log.warn(
              { receptionist: line.target },
              'an inside role answers the team only, so its phone number is not bound to the public address',
            );
            continue;
          }
          try {
            if (!numbers.ok || numbers.adapterId !== line.carrier) {
              throw new NumbersError(
                'invalid',
                `The phone company of this number is not connected on ${slug} any more.`,
              );
            }
            const adapter = numbers.instance as NumbersAdapter;
            await adapter.bind(line.provider_id, {
              voiceUrl: voiceWebhookUrl(publicBaseUrl, line.route),
              ...(line.fallback_url ? { fallbackUrl: line.fallback_url } : {}),
            });
            await markBound(ctx.home, line.route, true);
            log.info({ receptionist: line.target }, 'the phone number is bound to the public address');
            // Cardea answers again: the calls it never saw meanwhile show as missed (PANT-3654). Not awaited.
            if (adapter.incomingSince !== undefined) {
              const receptionist = line.target;
              void checkUnseen(
                { home: ctx.home, numbers: adapter, ...(ctx.missed ? { missed: ctx.missed } : {}) },
                line,
              ).catch((error) =>
                log.warn(
                  { err: error, receptionist },
                  'the phone company’s list of calls Cardea never saw was not read',
                ),
              );
            }
          } catch (error) {
            all = false;
            const why = error instanceof NumbersError ? error.message : 'The phone company did not take the address.';
            await markBound(ctx.home, line.route, false, why);
            log.warn(
              { err: error, receptionist: line.target },
              `the phone number could not be bound to the public address; run ${phoneSetupCommand(slug)}`,
            );
          }
        }
        return all;
      };

      const bindAll = async (publicBaseUrl: string): Promise<boolean> => {
        const standing = await install.read();
        let all = true;
        for (const row of phones) {
          // A copy of an install that may still answer elsewhere takes no number away from it (PANT-2886).
          const refusal = numbersRefusal(standing, row.id);
          if (refusal !== undefined) {
            for (const line of (await lines(ctx.home)).filter((one) => one.account === row.slug)) {
              await markBound(ctx.home, line.route, false, refusal);
            }
            log.warn({ receptionist: row.slug }, `the phone number is not connected. ${refusal}`);
            continue;
          }
          try {
            // Every number this account holds, whoever answers it, each at its own address (PANT-3521).
            const held = (await lines(ctx.home)).filter((line) => line.account === row.slug);
            if (held.length > 0) {
              all = (await bindHeld(row.slug, held, publicBaseUrl)) && all;
              continue;
            }
            // A phone number is a public line, never pointed at an inside role (PANT-3339). A role whose audience
            // cannot be read is bound as before: its conversations are walled in the runtime all the same.
            if ((await roleAudienceOf(ctx.home, row.slug).catch(() => 'outside' as const)) === 'inside') {
              log.warn(
                { receptionist: row.slug },
                'an inside role answers the team only, so its phone number is not bound to the public address',
              );
              continue;
            }
            const settings = ((await runtime.choose(row.slug, 'numbers'))?.settings ?? {}) as { numberId?: unknown };
            const numbers = await runtime.resolver.get(row.slug, 'numbers');
            if (typeof settings.numberId !== 'string' || !numbers.ok) {
              log.warn(
                { receptionist: row.slug },
                `no phone number is set up, so no call can arrive; run ${phoneSetupCommand(row.slug)}`,
              );
              continue;
            }
            const { e164 } = settings as { e164?: unknown };
            // Every number it had was let go.
            if (typeof e164 === 'string' && (await byNumber(ctx.home, e164)) !== undefined) continue;
            await bindPhoneNumber(
              { bindings, numbers: numbers.instance as NumbersAdapter },
              { receptionistId: row.id, numberId: settings.numberId, publicBaseUrl },
            );
            log.info({ receptionist: row.slug }, 'the phone number is bound to the public address');
          } catch (error) {
            all = false;
            log.warn(
              { err: error, receptionist: row.slug },
              `the phone number could not be bound to the public address; run ${phoneSetupCommand(row.slug)}`,
            );
          }
        }
        return all;
      };

      const provider = async () => (await install.read())[TUNNEL_PROVIDER_KEY];
      const publicAddress = async () => (await install.read())[PUBLIC_BASE_URL_KEY] || undefined;
      const chosen = await provider();
      const fixed = chosen === 'tailscale';
      const tunnelled = chosen === 'cloudflared' || fixed;
      if (!tunnelled && (await publicAddress()) === undefined) {
        log.warn(
          'no public address is set, so the carrier cannot reach this machine; run the setup wizard’s public address step',
        );
        return;
      }
      const local = listenerAt(ctx.publicUrl);
      tunnelHome = ctx.home;
      keeper = createLineKeeper({
        ...(tunnelled && {
          // Without a public address no call can arrive, but the operator's side still runs.
          open: async (signal: AbortSignal) => {
            if (fixed) {
              const funnel =
                deps.tailscale?.(ctx.home) ?? tailscaleHere(ctx.home, process.env).then(tailscaleFunnelProvider);
              return (await funnel).start(local, signal);
            }
            tunnels.delete(ctx.home);
            return (await (deps.cloudflared ?? pinnedCloudflared)(ctx.home)).start(local, signal);
          },
        }),
        // An address of the operator's own, taken into use while this tunnel runs, is not written over.
        stillOurs: async () => (await provider()) === chosen,
        address: publicAddress,
        async store(address) {
          if (!fixed) tunnels.set(ctx.home, address);
          await install.set(PUBLIC_BASE_URL_KEY, address);
        },
        bind: bindAll,
        async tell(problem) {
          for (const row of phones) {
            for (const line of await lines(ctx.home)) {
              if (line.account === row.slug) await markBound(ctx.home, line.route, false, problem);
            }
          }
        },
        answers: async (address) => {
          const found = await checkReachable(address);
          if (found.outcome === 'unreachable' && found.unknownName) return 'unknown_name';
          return found.outcome === 'reachable';
        },
        liveCalls: ctx.liveCalls ?? (async () => 0),
        warn: (error, message) => log.warn(error === undefined ? {} : { err: error }, message),
        ...deps.keeper,
      });
      await keeper.start();
    },
    async stop() {
      closing.abort();
      const running = keeper;
      keeper = undefined;
      if (tunnelHome !== undefined) tunnels.delete(tunnelHome);
      await running?.stop();
    },
  };
}
