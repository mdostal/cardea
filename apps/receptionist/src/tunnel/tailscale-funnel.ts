// The fixed free public address (PANT-4118): Tailscale Funnel publishes the public listener, and nothing else, at this
// computer's ts.net name. The name stays the same at every start, Tailscale makes the certificate, and Funnel keeps
// running in Tailscale's own service, so Cardea holds no process open for it.
//
// Tailscale asks a person two things once, each at an address of its own: to sign this computer in, and to allow
// Funnel for the account. Both come back as a TunnelError with the link; asking again afterwards goes on from there.
import { createTailscaleClient, type TailscaleCommand } from '../operator-address/tailscale.js';
import { type LocalAddress, TunnelError, type TunnelHandle, type TunnelProvider } from './port.js';

/** The ports Tailscale lets Funnel use. */
const FUNNEL_PORTS = [443, 8443, 10_000] as const;

const localTarget = ({ host, port }: LocalAddress): string =>
  `http://${host === '0.0.0.0' || host === '::' || host === 'localhost' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host}:${port}`;

export function tailscaleFunnelProvider(command: TailscaleCommand): TunnelProvider {
  const client = createTailscaleClient(command);
  const nameHere = async (): Promise<string> => {
    let status = await client.status();
    if (status.backendState !== 'Running') {
      const link = await client.askLogin();
      if (link !== undefined) {
        throw new TunnelError(
          'needs_link',
          'Sign this computer in to Tailscale (free) at the link, then check again.',
          link,
        );
      }
      status = await client.status();
    }
    if (status.backendState !== 'Running' || status.dnsName === undefined) {
      throw new TunnelError(
        'tailscale',
        'Tailscale is not signed in on this computer. Sign in there, then check again.',
      );
    }
    if (!/^[a-z0-9.-]+\.ts\.net$/.test(status.dnsName)) {
      throw new TunnelError('tailscale', 'Tailscale did not give this computer a ts.net name.');
    }
    return status.dnsName;
  };
  const handle = (publicUrl: string): TunnelHandle => ({
    publicUrl,
    onUrlChange() {
      // The name stays the same.
    },
    // Funnel stays on: turning it off at each stop would take the address down for nothing.
    async stop() {},
  });
  return {
    id: 'tailscale',
    async start(local) {
      const name = await nameHere();
      const target = localTarget(local);
      const urlAt = (port: number) => (port === 443 ? `https://${name}` : `https://${name}:${port}`);
      const before = await client.serveConfig();
      const at = (port: number) => `${name}:${port}`;
      const leadsHere = (port: number) => before.web[at(port)]?.replace(/\/+$/, '').toLowerCase() === target;
      const ours = FUNNEL_PORTS.find((port) => leadsHere(port) && before.funnel.includes(at(port)));
      if (ours !== undefined) return handle(urlAt(ours));
      // What another program publishes is never replaced.
      const port = FUNNEL_PORTS.find((one) => leadsHere(one) || !before.taken.includes(one));
      if (port === undefined) {
        throw new TunnelError(
          'tailscale',
          `Tailscale already publishes other things at ports ${FUNNEL_PORTS.join(', ')} of this computer, the only ones it offers. Free one (tailscale funnel status) and check again.`,
        );
      }
      const asked = await client.funnel(port, target);
      if (asked.link !== undefined) {
        throw new TunnelError(
          'needs_link',
          'Allow Funnel for your Tailscale account at the link: it lets the phone company reach this computer. Then check again.',
          asked.link,
        );
      }
      const after = await client.serveConfig();
      if (after.web[at(port)]?.replace(/\/+$/, '').toLowerCase() !== target || !after.funnel.includes(at(port))) {
        throw new TunnelError(
          'tailscale',
          asked.denied
            ? 'Tailscale does not let this account change its settings. Run once at a terminal: sudo tailscale set --operator=$USER. Then check again.'
            : 'Tailscale did not publish the address. Run tailscale funnel status at a terminal to see why, then check again.',
        );
      }
      return handle(urlAt(port));
    },
  };
}
