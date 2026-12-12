// The wizard's public-address step (D45, core step): choose the provider, show the address, check that
// it answers from the outside, and store it as `public_base_url`. It is written against the step seam
// of f6-wizard-plan-runner: an answer validated by its own schema (the answers file accepts it as is)
// and the dependencies passed in; the runner registers it when it is on dev.

import { z } from 'zod';
import { checkReachable, type Reachability } from '../../tunnel/check.js';
import { validateOwnUrl } from '../../tunnel/own-url.js';
import {
  type LocalAddress,
  OWN_ADDRESS_ALTERNATIVE,
  TUNNEL_PROVIDER_IDS,
  type TunnelHandle,
  type TunnelProvider,
  type TunnelProviderId,
} from '../../tunnel/port.js';
import type { InstallSettingsPort } from '../../tunnel/setting.js';

export const PUBLIC_ADDRESS_STEP_ID = 'public_address';

/** What the operator reads before choosing. */
export const PUBLIC_ADDRESS_STEP_TEXT = [
  'Public address. The phone carrier has to reach Cardea over the internet (https and wss), and this',
  'machine has no public address of its own. Choose one of:',
  '  cloudflared  Cardea starts a Cloudflare quick tunnel: no account, nothing to set up. Its address is',
  '               new each time Cardea starts, so Cardea re-binds your number on every start. Quick',
  '               tunnels carry no uptime guarantee and fall under the Cloudflare terms of use.',
  '  own_url      You give an https address of your own that already forwards to this machine, for',
  '               example a reverse proxy. It stays the same across restarts.',
].join('\n');

const ALLOWED = TUNNEL_PROVIDER_IDS.join(', ');

export const PublicAddressAnswerSchema = z.discriminatedUnion(
  'provider',
  [
    z.strictObject({ provider: z.literal('cloudflared') }),
    z.strictObject({ provider: z.literal('own_url'), url: z.string() }),
  ],
  { error: () => `public_address.provider must be one of: ${ALLOWED}` },
);
export type PublicAddressAnswer = z.infer<typeof PublicAddressAnswerSchema>;

export interface PublicAddressDeps {
  local: LocalAddress;
  /** Builds a provider; for cloudflared this ensures the pinned binary first. */
  provider(answer: PublicAddressAnswer): Promise<TunnelProvider>;
  install: InstallSettingsPort;
  say(text: string): void;
  check?: (publicUrl: string) => Promise<Reachability>;
  /** How long a fresh address may take to answer; quick tunnels took up to 14 s in the build-time check. */
  reachableWithinMs?: number;
  pollMs?: number;
}

export interface PublicAddressResult {
  provider: TunnelProviderId;
  publicUrl: string;
  /** Still running, so later steps can bind numbers to it; the caller stops it. */
  handle: TunnelHandle;
}

/** Parses an answer; throws naming the allowed providers or the own-address rule that failed. */
export function parsePublicAddressAnswer(value: unknown): PublicAddressAnswer {
  const result = PublicAddressAnswerSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid public address answer: ${result.error.issues.map((issue) => issue.message).join('; ')}`);
  }
  if (result.data.provider === 'own_url') return { provider: 'own_url', url: validateOwnUrl(result.data.url) };
  return result.data;
}

export async function runPublicAddressStep(answer: unknown, deps: PublicAddressDeps): Promise<PublicAddressResult> {
  const parsed = parsePublicAddressAnswer(answer);
  const check = deps.check ?? ((url: string) => checkReachable(url));
  const provider = await deps.provider(parsed);
  const handle = await provider.start(deps.local);
  deps.say(`Public address: ${handle.publicUrl}`);

  const deadline = Date.now() + (deps.reachableWithinMs ?? 30_000);
  let last: Reachability;
  for (;;) {
    last = await check(handle.publicUrl);
    if (last.outcome === 'reachable' || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, deps.pollMs ?? 1_000));
  }
  if (last.outcome !== 'reachable') {
    await handle.stop();
    const detail =
      last.outcome === 'wrong_service'
        ? `another service answered (HTTP ${last.status})`
        : `it did not answer (${last.reason})`;
    const way = parsed.provider === 'cloudflared' ? OWN_ADDRESS_ALTERNATIVE : 'Check that it forwards to this machine.';
    throw new Error(`The public address ${handle.publicUrl} is not reachable: ${detail}. Nothing was stored. ${way}`);
  }

  deps.install.set('tunnel.provider', parsed.provider);
  deps.install.set('public_base_url', handle.publicUrl);
  deps.say('The address answers from the outside and is stored as public_base_url.');
  return { provider: parsed.provider, publicUrl: handle.publicUrl, handle };
}
