// The owner connects their Drive and picks the folders Cardea may read, on Google's own page (PANT-5011, D269).
//
// Google's picker for desktop apps is the consent page with a few more words: `drive.file` and nothing else,
// `trigger_onepick` to open the picker after the yes, folders allowed. The answer comes back to the same loopback
// listener as the calendar grant, with the ids picked. Only folders become chosen folders; a file picked by itself
// is left out, because what Cardea reads is decided by folder (the reader's wall). When no folder was picked the
// grant is given up at once and nothing is kept.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarGrantError } from '../../../contracts/calendar.js';
import {
  consentAddress,
  consentSecrets,
  GRANT_WAIT_MS,
  type GrantSeams,
  oneReply,
  redeemGrant,
} from '../../calendar/google/grant.js';
import { revokeGoogleGrant } from '../../calendar/google/install.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from '../../calendar/google/tokens.js';
import { fetchIcsFeed } from '../../calendar/ics-feed/index.js';
import { type ChosenFolder, DRIVE_FILES_URL, DRIVE_SCOPES, FOLDER_MIME, isDriveId } from './settings.js';

/** At most this many picked ids are looked at. */
const PICKED_MAX = 50;

/** Google's picker page for this consent: the consent address with the picker's own words. */
export function pickerAddress(opts: {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}): string {
  const address = new URL(consentAddress({ ...opts, scopes: DRIVE_SCOPES }));
  address.searchParams.set('trigger_onepick', 'true');
  address.searchParams.set('allow_multiple', 'true');
  address.searchParams.set('allow_folder_selection', 'true');
  return address.href;
}

/** The ids the picker named, well-formed and each once. */
export function pickedIds(params: URLSearchParams): string[] {
  const ids = (params.get('picked_file_ids') ?? '').split(',').map((id) => id.trim());
  return [...new Set(ids.filter(isDriveId))].slice(0, PICKED_MAX);
}

export class DrivePickError extends Error {
  constructor() {
    super('No folder was picked, so Cardea keeps nothing. Run cardea drive connect again and pick a folder.');
    this.name = 'DrivePickError';
  }
}

const Picked = z.object({
  id: z.string(),
  name: z.string().default(''),
  mimeType: z.string(),
  trashed: z.boolean().default(false),
});

export interface DriveConnection {
  grant: Secret;
  folders: ChosenFolder[];
  /** How many picked files were not folders and were left out. */
  leftOut: number;
}

export async function connectDrive(
  opts: {
    clientId: string;
    clientSecret: Secret;
    limits: GoogleLimits;
    show: (address: string, port: number) => void;
    signal: AbortSignal;
  } & GrantSeams,
): Promise<DriveConnection> {
  const { state, verifier, challenge } = consentSecrets();
  const { code, redirectUri, params } = await oneReply(
    state,
    (port) =>
      opts.show(
        pickerAddress({ clientId: opts.clientId, redirectUri: `http://127.0.0.1:${port}`, challenge, state }),
        port,
      ),
    opts.waitMs ?? GRANT_WAIT_MS,
    opts.signal,
  );
  const grant = await redeemGrant({
    clientId: opts.clientId,
    clientSecret: opts.clientSecret,
    code,
    verifier,
    redirectUri,
    scopes: DRIVE_SCOPES,
    exact: true,
    limits: opts.limits,
    signal: opts.signal,
  });
  try {
    const tokens = createAccessTokens({
      clientId: opts.clientId,
      clientSecret: async () => opts.clientSecret,
      refreshToken: async () => grant,
      limits: opts.limits,
    });
    const ids = pickedIds(params);
    const folders: ChosenFolder[] = [];
    for (const id of ids) {
      const token = await tokens.get(opts.signal);
      const url = new URL(`${DRIVE_FILES_URL}/${id}`);
      url.search = new URLSearchParams({ fields: 'id,name,mimeType,trashed', supportsAllDrives: 'true' }).toString();
      const answer = await fetchIcsFeed(url, {
        ...opts.limits,
        signal: opts.signal,
        maxRedirects: 0,
        statusReason: (status) => (status === 401 || status === 403 ? 'unauthorised' : 'provider_error'),
        request: { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${token.reveal()}` } },
      });
      const picked = parseAnswer(Picked, answer);
      if (picked.id === id && picked.mimeType === FOLDER_MIME && !picked.trashed)
        folders.push({ id, name: picked.name.slice(0, 500) });
    }
    if (folders.length === 0) throw new DrivePickError();
    return { grant, folders, leftOut: ids.length - folders.length };
  } catch (error) {
    // Nothing is kept, so Google keeps nothing either.
    await revokeGoogleGrant(grant, opts.limits, new AbortController().signal);
    throw error instanceof DrivePickError || error instanceof CalendarGrantError ? error : new DrivePickError();
  }
}
