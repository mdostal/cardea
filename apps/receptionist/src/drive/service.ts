// The owner's Drive, for the owner only (PANT-5011, D269). This is the one door to `adapters/drive`: the `drive.*`
// operations open it, and nothing a caller talks to does. No receptionist, channel, knowledge level or in-call
// step imports it (test/boundary/drive-owner-only.test.ts), so what sits in the owner's folders, company records, equity
// and spending among it, has no path to a caller.

import type { GrantSeams } from '../adapters/calendar/google/grant.js';
import { installGoogleKeys, revokeGoogleGrant } from '../adapters/calendar/google/install.js';
import type { GoogleLimits } from '../adapters/calendar/google/tokens.js';
import { createAccessTokens } from '../adapters/calendar/google/tokens.js';
import { connectDrive, type DriveConnection } from '../adapters/drive/google/picker.js';
import {
  createDriveReader,
  type DriveFile,
  type DriveReader,
  DriveRefusal,
  type DriveText,
} from '../adapters/drive/google/reader.js';
import type { ChosenFolder } from '../adapters/drive/google/settings.js';
import { driveFolders, driveGrant, removeDrive, storeDrive } from '../adapters/drive/google/store.js';
import type { HomePath } from '../home/resolve.js';

export type { DriveFile, DriveText };
export { DriveRefusal };

export interface DriveStatus {
  /** True when a grant is kept and at least one folder was chosen with it. */
  connected: boolean;
  /** False when the install's Google client is not given yet (cardea settings, the Google sign-in). */
  client: boolean;
  folders: ChosenFolder[];
}

export interface DriveServices {
  status(home: HomePath): Promise<DriveStatus>;
  /** Opens Google's picker from this machine and keeps what the owner picked, in place of any earlier choice. */
  connect(home: HomePath, signal: AbortSignal): Promise<{ folders: ChosenFolder[]; leftOut: number }>;
  files(home: HomePath, words: string | undefined, signal: AbortSignal): Promise<DriveFile[]>;
  read(home: HomePath, fileId: string, signal: AbortSignal): Promise<DriveText>;
  /** Gives the grant up at Google and forgets the folders; `revoked` is false when Google could not be asked. */
  disconnect(home: HomePath, signal: AbortSignal): Promise<{ revoked: boolean }>;
}

export class DriveNotConnected extends Error {
  constructor(reason: 'client' | 'grant') {
    super(
      reason === 'client'
        ? 'The install has no Google client yet; set up the Google sign-in first, then run cardea drive connect.'
        : 'No Drive folders are connected; run cardea drive connect at this terminal.',
    );
    this.name = 'DriveNotConnected';
  }
}

export interface DriveServicesDeps {
  limits?: GoogleLimits;
  /** Where the picker address is shown; stderr of this process by default. */
  show?: (address: string) => void;
  /** Test seam: the picker flow. */
  connect?: typeof connectDrive;
  grantSeams?: GrantSeams;
}

export function createDriveServices(deps: DriveServicesDeps = {}): DriveServices {
  const limits = deps.limits ?? {};
  const show =
    deps.show ??
    ((address: string) =>
      process.stderr.write(`Open on this machine to choose the Drive folders Cardea may read: ${address}\n`));

  async function reader(home: HomePath): Promise<DriveReader> {
    const keys = await installGoogleKeys(home);
    if (keys === undefined) throw new DriveNotConnected('client');
    const grant = await driveGrant(home);
    const folders = await driveFolders(home);
    if (grant === undefined || folders.length === 0) throw new DriveNotConnected('grant');
    const tokens = createAccessTokens({
      clientId: keys.clientId,
      clientSecret: async () => keys.clientSecret,
      refreshToken: async () => grant,
      limits,
    });
    return createDriveReader({ tokens, folders, limits });
  }

  return {
    async status(home) {
      const keys = await installGoogleKeys(home);
      const folders = await driveFolders(home);
      return { connected: folders.length > 0, client: keys !== undefined, folders };
    },

    async connect(home, signal) {
      const keys = await installGoogleKeys(home);
      if (keys === undefined) throw new DriveNotConnected('client');
      const connection: DriveConnection = await (deps.connect ?? connectDrive)({
        clientId: keys.clientId,
        clientSecret: keys.clientSecret,
        limits,
        show: (address) => show(address),
        signal,
        ...deps.grantSeams,
      });
      const earlier = await driveGrant(home);
      await storeDrive(home, connection.grant, connection.folders);
      // The earlier grant is replaced; Google need not keep it.
      if (earlier !== undefined) await revokeGoogleGrant(earlier, limits, signal).catch(() => false);
      return { folders: connection.folders, leftOut: connection.leftOut };
    },

    async files(home, words, signal) {
      return (await reader(home)).files(words, signal);
    },

    async read(home, fileId, signal) {
      return (await reader(home)).read(fileId, signal);
    },

    async disconnect(home, signal) {
      const grant = await driveGrant(home);
      const revoked = grant === undefined ? true : await revokeGoogleGrant(grant, limits, signal);
      await removeDrive(home);
      return { revoked };
    },
  };
}
