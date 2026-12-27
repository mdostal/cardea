// The public-address port (D45, s1-tunnel). The carrier must reach Cardea over https and wss; a
// TunnelProvider gives the install one public base URL for its local listener. It is an internal port,
// not a registry capability (B4.26 fixes the capability ids); the install setting
// `tunnel.provider` selects the implementation.

export const TUNNEL_PROVIDER_IDS = ['cloudflared', 'own_url'] as const;
export type TunnelProviderId = (typeof TUNNEL_PROVIDER_IDS)[number];

/** The local listener the public address forwards to. */
export interface LocalAddress {
  host: string;
  port: number;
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
  'timeout' | 'invalid_own_url' | 'unsupported_platform' | 'checksum_mismatch' | 'download_failed';

/** A tunnel failure with a stable code; the message names the cause and, where one exists, the way out. */
export class TunnelError extends Error {
  constructor(
    readonly code: TunnelErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TunnelError';
  }
}

/** The sentence every tunnel failure that the operator can route around ends with. */
export const OWN_ADDRESS_ALTERNATIVE =
  'Alternatively, choose the "own_url" public address provider and give an https address of your own that forwards to this machine.';
