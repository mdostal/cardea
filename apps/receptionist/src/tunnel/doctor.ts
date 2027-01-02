// The public address's doctor findings, all offline: a provider is set, it is one Cardea still has, and
// `public_base_url` is https.

import { validateOwnUrl } from './own-url.js';
import { LINK_REMOVED, REMOVED_PROVIDER } from './port.js';

export interface TunnelFinding {
  id: 'tunnel.provider' | 'tunnel.public_base_url';
  level: 'ok' | 'warn' | 'fail';
  message: string;
}

export interface TunnelDoctorInput {
  /** As stored: an install from before 0.1.3 may still name the removed changing link. */
  settings: { public_base_url?: string; tunnel?: { provider: string } };
}

export function tunnelFindings(input: TunnelDoctorInput): TunnelFinding[] {
  const findings: TunnelFinding[] = [];
  const provider = input.settings.tunnel?.provider;
  if (provider === undefined) {
    findings.push({
      id: 'tunnel.provider',
      level: 'warn',
      message: 'No public address provider is set; run the setup wizard so callers can reach Cardea.',
    });
  } else if (provider === REMOVED_PROVIDER) {
    // Its stored address is from the last start of an older version and leads nowhere now.
    findings.push({ id: 'tunnel.provider', level: 'fail', message: LINK_REMOVED });
    return findings;
  } else {
    findings.push({ id: 'tunnel.provider', level: 'ok', message: `Public address provider: ${provider}.` });
  }

  const url = input.settings.public_base_url;
  if (url === undefined) {
    findings.push({ id: 'tunnel.public_base_url', level: 'warn', message: 'public_base_url is not set.' });
  } else {
    try {
      validateOwnUrl(url);
      findings.push({ id: 'tunnel.public_base_url', level: 'ok', message: 'public_base_url is an https address.' });
    } catch (error) {
      findings.push({ id: 'tunnel.public_base_url', level: 'fail', message: (error as Error).message });
    }
  }
  return findings;
}
