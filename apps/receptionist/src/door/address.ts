// The private address of the shared page (PANT-4909): `tailscale serve` publishes its loopback listener to the
// operator's own tailnet at the computer's name, and nobody else. Trust rules:
// - never through Funnel: with Funnel on at its port, or leading to it from any other, nothing is published and the
//   shared page does not start;
// - what another program published stays: the first free port of 443 and 8443 to 8449 is taken, or the one asked for;
// - the address is chosen once and kept, since the icons and sign-ins of every device belong to it.
import { OperatorAddressError, type OperatorListener } from '../operator-address/port.js';
import {
  createTailscaleClient,
  NOT_SIGNED_IN_PAGE,
  type ServeConfig,
  serveTarget,
  type TailscaleCommand,
} from '../operator-address/tailscale.js';
import type { DoorAddress } from './store.js';

export const DOOR_ADDRESS_PORTS = [443, 8443, 8444, 8445, 8446, 8447, 8448, 8449] as const;

const same = (a: string | undefined, b: string) => a?.replace(/\/+$/, '').toLowerCase() === b.toLowerCase();

/** Ports where Funnel would put the shared page on the internet. */
function funnelPorts(config: ServeConfig, name: string, target: string, port?: number): string[] {
  return config.funnel.filter((at) => same(config.web[at], target) || at === `${name}:${port}`);
}

function refuseFunnel(open: readonly string[]): void {
  if (open.length === 0) return;
  throw new OperatorAddressError(
    'funnel_on',
    `Tailscale Funnel is on for ${open.join(', ')}, which puts that address on the internet. The page of all your companies must stay private: turn Funnel off there and try again.`,
  );
}

export function createDoorAddress(command: TailscaleCommand, listener: OperatorListener) {
  const client = createTailscaleClient(command);
  const target = serveTarget(listener);

  async function name(): Promise<string> {
    const { backendState, dnsName, certDomains } = await client.status();
    if (backendState !== 'Running' || dnsName === undefined)
      throw new OperatorAddressError(
        'not_signed_in',
        'This computer is not signed in to Tailscale. Run tailscale login and try again.',
        NOT_SIGNED_IN_PAGE,
      );
    if (!/^[a-z0-9.-]+\.ts\.net$/.test(dnsName))
      throw new OperatorAddressError('invalid_url', 'Tailscale did not return a ts.net name.');
    if (!certDomains.includes(dnsName))
      throw new OperatorAddressError(
        'https_off',
        'HTTPS certificates are off for your tailnet. Turn them on at https://login.tailscale.com/admin/dns and try again.',
      );
    return dnsName;
  }
  const urlOf = (host: string, port: number) => (port === 443 ? `https://${host}` : `https://${host}:${port}`);

  return {
    /** The address it would take, before anything is published. */
    async choose(asked?: number): Promise<DoorAddress> {
      const host = await name();
      const config = await client.serveConfig();
      const free = (port: number) => !config.taken.includes(port) || same(config.web[`${host}:${port}`], target);
      if (asked !== undefined && !free(asked))
        throw new OperatorAddressError(
          'serve_taken',
          `Something else is already published at ${urlOf(host, asked)}; Cardea does not replace it. Choose another port.`,
        );
      const port = asked ?? DOOR_ADDRESS_PORTS.find(free);
      if (port === undefined)
        throw new OperatorAddressError(
          'serve_taken',
          `Every port of ${host} that Cardea may take is in use (443 and 8443 to 8449). Free one, or name another with --port.`,
        );
      refuseFunnel(funnelPorts(config, host, target, port));
      return { url: urlOf(host, port), port };
    },

    /** Publishes it, and looks again: Funnel may have been turned on meanwhile. */
    async publish({ url, port }: DoorAddress): Promise<void> {
      const at = `${new URL(url).hostname}:${port}`;
      const before = await client.serveConfig();
      if (!same(before.web[at], target) && (await client.serve(target, port)).code !== 0)
        throw new OperatorAddressError(
          'serve_failed',
          'Tailscale could not publish the address. Run tailscale serve status to see why.',
        );
      try {
        await this.check({ url, port });
      } catch (error) {
        if (!same(before.web[at], target)) await client.unserve(port).catch(() => undefined);
        throw error;
      }
    },

    /** Throws unless the address leads to this listener and stays off the internet. */
    async check({ url, port }: DoorAddress): Promise<void> {
      const host = new URL(url).hostname;
      const config = await client.serveConfig();
      refuseFunnel(funnelPorts(config, host, target, port));
      if (!same(config.web[`${host}:${port}`], target))
        throw new OperatorAddressError(
          'serve_failed',
          `${url} does not lead to the page of all your companies. Run cardea door address to publish it again.`,
        );
    },

    /** Gives the address back when it still leads to this listener; leaves anything else alone. */
    async unpublish({ url, port }: DoorAddress): Promise<boolean> {
      const at = `${new URL(url).hostname}:${port}`;
      const config = await client.serveConfig();
      if (!same(config.web[at], target)) return false;
      await client.unserve(port);
      return true;
    },
  };
}
export type DoorAddresses = ReturnType<typeof createDoorAddress>;
