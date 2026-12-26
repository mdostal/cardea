// What `cardea start` does for the phone path once the listeners are up (s1-wizard-e2e, D45). For
// every ready receptionist whose settings name the phone channel it makes sure the number's voice
// webhook points at this install's public address. When the install uses a quick tunnel, it starts
// the tunnel to the public listener first, stores the address it was given as `public_base_url`
// and binds again whenever the tunnel reports a new one. A receptionist that joins meetings through the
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
import { meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { ReceptionistRow } from '../store/system-store.js';
import { ensureBinary } from '../tunnel/binary.js';
import { cloudflaredProvider } from '../tunnel/cloudflared.js';
import type { TunnelHandle, TunnelProvider } from '../tunnel/port.js';
import { bindPhoneNumber } from './bind.js';
import { bookNumber, markNumber, readBook } from './number-book.js';
import { PUBLIC_BASE_URL_KEY } from './stored.js';

/** The install setting that names how this install gets its public address. */
export const TUNNEL_PROVIDER_KEY = 'tunnel.provider';

/** The address each home's quick tunnel has now, while this process holds it open. */
const tunnels = new Map<HomePath, string>();

/** The quick tunnel's address, or undefined when this process runs none: the stored one is from an earlier start. */
export const tunnelAddress = (home: HomePath): string | undefined => tunnels.get(home);

export interface PhoneStartHookDeps {
  /** The quick-tunnel provider for a home, its pinned binary in place. Test seam; production downloads and checks it. */
  cloudflared?(home: HomePath): Promise<TunnelProvider>;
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
  let tunnel: TunnelHandle | undefined;
  let held: HomePath | undefined;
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

      const bindAll = async (publicBaseUrl: string): Promise<void> => {
        for (const row of phones) {
          try {
            // A phone number is a public line, never pointed at an inside role (PANT-3339). A role whose audience
            // cannot be read is bound as before: its conversations are walled in the runtime all the same.
            if ((await roleAudienceOf(ctx.home, row.slug).catch(() => 'outside' as const)) === 'inside') {
              log.warn(
                { receptionist: row.slug },
                'an inside role answers the team only, so its phone number is not bound to the public address',
              );
              continue;
            }
            const chosen = await runtime.choose(row.slug, 'numbers');
            const { numberId, e164 } = (chosen?.settings ?? {}) as { numberId?: unknown; e164?: unknown };
            // The number of an install from before the number book is written in it, and never taken from a
            // receptionist it moved to since (PANT-3521).
            if (chosen && typeof numberId === 'string' && typeof e164 === 'string') {
              await bookNumber(
                ctx.home,
                { e164, numberId, role: row.slug, adapterId: chosen.adapterId },
                { keep: true },
              );
            }
            const book = await readBook(ctx.home);
            const own = book.filter((one) => one.role === row.slug && one.state === 'in_use');
            const known = book.some((one) => one.e164 === e164);
            const wanted: Array<{ numberId: string; e164?: string }> = [...own];
            // Settings that name only the carrier's id of a number still get their calls.
            if (typeof numberId === 'string' && !known) wanted.push({ numberId });
            const numbers = await runtime.resolver.get(row.slug, 'numbers');
            if (wanted.length === 0 || !numbers.ok) {
              log.warn(
                { receptionist: row.slug },
                `no phone number is set up, so no call can arrive; run ${phoneSetupCommand(row.slug)}`,
              );
              continue;
            }
            for (const number of wanted) {
              const mark = async (problem?: string) => {
                if (number.e164 === undefined) return;
                await markNumber(ctx.home, number.e164, {
                  waitingStart: false,
                  ...(problem === undefined ? {} : { problem }),
                });
              };
              try {
                await bindPhoneNumber(
                  { bindings, numbers: numbers.instance as NumbersAdapter },
                  { receptionistId: row.id, numberId: number.numberId, publicBaseUrl },
                );
                await mark();
                log.info({ receptionist: row.slug }, 'the phone number is bound to the public address');
              } catch (error) {
                await mark(
                  error instanceof NumbersError
                    ? error.message
                    : 'The phone company did not take the address for calls.',
                );
                log.warn(
                  { err: error, receptionist: row.slug },
                  `the phone number could not be bound to the public address; run ${phoneSetupCommand(row.slug)}`,
                );
              }
            }
          } catch (error) {
            log.warn(
              { err: error, receptionist: row.slug },
              `the phone number could not be bound to the public address; run ${phoneSetupCommand(row.slug)}`,
            );
          }
        }
      };

      const stored = await install.read();
      let publicBaseUrl = stored[PUBLIC_BASE_URL_KEY];
      if (stored[TUNNEL_PROVIDER_KEY] === 'cloudflared') {
        const local = new URL(ctx.publicUrl);
        let handle: TunnelHandle;
        try {
          const provider = await (deps.cloudflared ?? pinnedCloudflared)(ctx.home);
          handle = await provider.start({ host: local.hostname.replace(/^\[|\]$/g, ''), port: Number(local.port) });
        } catch (error) {
          // Without a public address no call can arrive, but the operator's side still runs.
          log.warn(
            { err: error },
            'the quick tunnel did not start, so no phone call can arrive; start Cardea again, or use an https address of your own (the setup wizard’s public address step)',
          );
          return;
        }
        tunnel = handle;
        const adopt = async (address: string): Promise<void> => {
          tunnels.set(ctx.home, address);
          await install.set(PUBLIC_BASE_URL_KEY, address);
          await bindAll(address);
        };
        handle.onUrlChange((address) => {
          if (tunnel !== handle) return;
          void adopt(address).catch((error) => log.warn({ err: error }, 'a new public address was not adopted'));
        });
        publicBaseUrl = handle.publicUrl;
        tunnels.set(ctx.home, publicBaseUrl);
        held = ctx.home;
        await install.set(PUBLIC_BASE_URL_KEY, publicBaseUrl);
      }
      if (publicBaseUrl === undefined || publicBaseUrl === '') {
        log.warn(
          'no public address is set, so the carrier cannot reach this machine; run the setup wizard’s public address step',
        );
        return;
      }
      await bindAll(publicBaseUrl);
    },
    async stop() {
      closing.abort();
      const running = tunnel;
      tunnel = undefined;
      if (held !== undefined) tunnels.delete(held);
      await running?.stop();
    },
  };
}
