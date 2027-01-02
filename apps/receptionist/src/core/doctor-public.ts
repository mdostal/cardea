// The doctor finding for the public address (S1.76): adapters that declare routes are reachable only
// through `public_base_url`, which must be set and https. Offline, like every doctor check.

export interface PublicEndpointFinding {
  id: 'public.base_url';
  level: 'ok' | 'warn';
  message: string;
  fix?: string;
}

export interface PublicEndpointDoctorInput {
  /** The ids of the registered adapters that declare routes. */
  routedAdapters: readonly string[];
  /** The install setting `public_base_url`, when set. */
  publicBaseUrl?: string | undefined;
}

const FIX =
  'Run the Cardea setup wizard and choose a public address: the free fixed address through Tailscale, or your own https address.';

/**
 * No finding when no adapter declares routes. Otherwise `ok` when `public_base_url` is an https URL,
 * and a warning that names the fix when it is missing, unreadable or not https. The address itself
 * is never printed.
 */
export function publicEndpointFindings(input: PublicEndpointDoctorInput): PublicEndpointFinding[] {
  if (input.routedAdapters.length === 0) return [];
  const who = input.routedAdapters.join(', ');
  const value = input.publicBaseUrl?.trim();
  if (value === undefined || value === '') {
    return [
      {
        id: 'public.base_url',
        level: 'warn',
        message: `public_base_url is not set, so nothing outside this machine can reach the routes of ${who}.`,
        fix: FIX,
      },
    ];
  }
  let protocol: string | undefined;
  try {
    protocol = new URL(value).protocol;
  } catch {
    protocol = undefined;
  }
  if (protocol !== 'https:') {
    return [
      {
        id: 'public.base_url',
        level: 'warn',
        message: `public_base_url is not an https address; carriers call only https, so the routes of ${who} are unreachable.`,
        fix: FIX,
      },
    ];
  }
  return [{ id: 'public.base_url', level: 'ok', message: 'public_base_url is an https address.' }];
}
