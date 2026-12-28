// The operator address (s12-operator-address, D92): the https address at which the operator's own
// devices, a phone first, reach the operator listener. It is not the public address (D45): that one
// carries calls and booking pages to anyone; this one is for the operator's devices only and is never
// on the internet (D27).
//
//   none        the default: loopback only, so the app installs on this machine's desktop browser
//   tailscale   `tailscale serve` publishes the operator listener to the operator's own tailnet at its
//               ts.net name, with a certificate every browser already trusts; Funnel is refused
//   own_url     an https address the operator already runs in front of the listener on their own
//               network; refused when it resolves to a public IP
//
// Cardea makes no CA and no certificate: trust comes only from a chain the phone already trusts.

export const OPERATOR_ADDRESS_PROVIDER_IDS = Object.freeze(['none', 'tailscale', 'own_url'] as const);
export type OperatorAddressProviderId = (typeof OPERATOR_ADDRESS_PROVIDER_IDS)[number];

/** An adapter that is planned and not built yet (D90): listed greyed with its ticket, never choosable. */
export interface PlannedOperatorAddressProvider {
  id: string;
  label: string;
  ticket: string;
}

/** The planned adapters, shown greyed in the wizard, settings and `operator_address.get`. Building one removes it here. */
export const PLANNED_OPERATOR_ADDRESS_PROVIDERS: readonly PlannedOperatorAddressProvider[] = Object.freeze([]);

/** Install settings (the `install_settings` table). */
export const OPERATOR_PROVIDER_KEY = 'operator_address.provider';
export const OPERATOR_URL_KEY = 'operator_address.url';

export const OPERATOR_ADDRESS_LABELS: Readonly<Record<OperatorAddressProviderId, string>> = Object.freeze({
  none: 'Only this computer',
  tailscale: 'Tailscale (your own private network)',
  own_url: 'My own https address on my network',
});

export type OperatorAddressErrorCode =
  | 'invalid_url'
  | 'public_ip'
  | 'unresolved'
  | 'not_installed'
  | 'not_signed_in'
  | 'https_off'
  | 'funnel_on'
  | 'serve_taken'
  | 'serve_failed'
  | 'check_failed';

/**
 * Why an operator address was refused; the message is Cardea's own words, safe to show and log. `page` is the same
 * words for a person in the browser where the terminal's form names a command (PANT-3649); absent, both read alike.
 */
export class OperatorAddressError extends Error {
  constructor(
    readonly code: OperatorAddressErrorCode,
    message: string,
    readonly page?: string,
  ) {
    super(message);
    this.name = 'OperatorAddressError';
  }
}

/** The operator listener as this machine reaches it. */
export interface OperatorListener {
  host: string;
  port: number;
}

/** What an adapter made ready: the https origin, and how to undo it when the check fails. */
export interface PreparedAddress {
  url: string;
  /** Undoes what `prepare` changed (a serve it added); nothing when it changed nothing. */
  addedTarget?: string;
  undo?(): Promise<void>;
}

export interface OperatorAddressProvider {
  id: Exclude<OperatorAddressProviderId, 'none'>;
  prepare(listener: OperatorListener): Promise<PreparedAddress>;
}

/** The host name of an https origin, lower-cased, for the host guard. */
export function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase();
}
