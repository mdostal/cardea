// The public-address port (D45, s1-tunnel). The carrier must reach Cardea over https and wss; a
// TunnelProvider gives the install one public base URL for its local listener. It is an internal port,
// not a registry capability (B4.26 fixes the capability ids); the install setting
// `tunnel.provider` selects the implementation.

/**
 * `tailscale`: a free fixed address through Tailscale Funnel (PANT-4118). `own_url`: an https address the
 * operator already has.
 */
export const TUNNEL_PROVIDER_IDS = ['tailscale', 'own_url'] as const;
export type TunnelProviderId = (typeof TUNNEL_PROVIDER_IDS)[number];

/**
 * What an install before 0.1.3 stored for the free changing link. That link is not part of Cardea any more
 * (D264): an install still set to it gets no public address, and is told so wherever it looks.
 */
export const REMOVED_PROVIDER = 'cloudflared';

/** What a person reads while the install is still set to the removed changing link. */
export const LINK_REMOVED =
  'This install was set to the free changing link. Cardea no longer includes it (since 0.1.3), so no call can arrive until you choose a fixed address. There are two: the free fixed address through Tailscale, which stays the same and needs a free account once, or an https address of your own. Choose one in the page under Settings, Phone line, or run cardea public-address fixed for the free one, or cardea public-address set <https address> for your own. When cardea public-address check says that calls use the new address, start Cardea again once, so that it watches the address.';

/** The two commands that end it, for a check that names a fix. */
export const LINK_REMOVED_FIX =
  'Run cardea public-address fixed for the free fixed address, or cardea public-address set <https address> for your own. When cardea public-address check says that calls use the new address, start Cardea again once.';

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
  /** The current public base URL, `https://...` with no trailing slash. */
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
