// The public-address port (D45, s1-tunnel). The carrier must reach Cardea over https and wss; a
// TunnelProvider gives the install one public base URL for its local listener. It is an internal port,
// not a registry capability (B4.26 fixes the capability ids); the install setting
// `tunnel.provider` selects the implementation.

/**
 * `cloudflared`: a free link that is new at each start. `tailscale`: a free fixed address through Tailscale Funnel
 * (PANT-4118). `own_url`: an https address the operator already has.
 */
export const TUNNEL_PROVIDER_IDS = ['cloudflared', 'tailscale', 'own_url'] as const;
export type TunnelProviderId = (typeof TUNNEL_PROVIDER_IDS)[number];

/** The local listener the public address forwards to. */
export interface LocalAddress {
  host: string;
  port: number;
}

/** The listener of a local address such as `http://127.0.0.1:8753`. */
export function listenerAt(url: string): LocalAddress {
  const { hostname, port } = new URL(url);
  return { host: hostname.replace(/^\[|\]$/g, ''), port: Number(port) };
}

export type UrlChangeListener = (publicUrl: string) => void;

export interface TunnelHandle {
  /** The current public base URL, `https://...` with no trailing slash. Changes when a quick tunnel restarts. */
  readonly publicUrl: string;
  /** Called once per change of `publicUrl`, so numbers bound to the old address can be re-bound. */
  onUrlChange(listener: UrlChangeListener): void;
  /** Ends the tunnel. Idempotent: a second call resolves without doing anything. */
  stop(): Promise<void>;
}

export interface TunnelProvider {
  readonly id: TunnelProviderId;
  /** An aborted `signal` ends a start that is still waiting for its address. */
  start(local: LocalAddress, signal?: AbortSignal): Promise<TunnelHandle>;
}

export type TunnelErrorCode =
  | 'timeout'
  | 'invalid_own_url'
  | 'unsupported_platform'
  | 'checksum_mismatch'
  | 'download_failed'
  /** Tailscale waits for the person at `link`. */
  | 'needs_link'
  | 'tailscale';

/** A tunnel failure with a stable code; the message names the cause and, where one exists, the way out. */
export class TunnelError extends Error {
  constructor(
    readonly code: TunnelErrorCode,
    message: string,
    readonly link?: string,
  ) {
    super(message);
    this.name = 'TunnelError';
  }
}

/** The sentence every tunnel failure that the operator can route around ends with. */
export const OWN_ADDRESS_ALTERNATIVE =
  'Alternatively, choose the "own_url" public address provider and give an https address of your own that forwards to this machine.';
