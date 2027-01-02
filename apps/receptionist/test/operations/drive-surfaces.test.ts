// PANT-5011 (D269, D27): the owner's Drive operations. Listing and reading need `read_sensitive`; connecting opens
// Google's picker on this machine, so it is asked at the terminal and nowhere else; everything Drive holds comes back
// as marked `document` data; a refusal is fixed text. The Drive service is faked; no request leaves the machine.
import { describe, expect, it } from 'vitest';
import { untrustedPaths } from '../../src/control/untrusted.js';
import type { DriveServices } from '../../src/drive/service.js';
import { DriveRefusal } from '../../src/drive/service.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices, OperationVia } from '../../src/operations/types.js';
import { makeHome } from '../store/fixtures.js';

const CHOSEN = { id: 'chosenFolder01', name: 'Clients' };
const INSIDE = { id: 'insideNote001', name: 'Client list', mime: 'text/plain', modified: null, folder: CHOSEN.id };

function fakeDrive(): DriveServices & { connects: number } {
  const fake = {
    connects: 0,
    status: async () => ({ connected: true, client: true, folders: [CHOSEN] }),
    connect: async () => {
      fake.connects++;
      return { folders: [CHOSEN], leftOut: 1 };
    },
    files: async () => [INSIDE],
    read: async (_home: unknown, fileId: string) => {
      if (fileId !== INSIDE.id) throw new DriveRefusal('outside');
      return { file: INSIDE, text: 'a'.repeat(70_000), truncated: false };
    },
    disconnect: async () => ({ revoked: true }),
  };
  return fake;
}

function ctx(drive: DriveServices, via: OperationVia, confirmedVia?: 'prompt') {
  return createOperationContext({
    home: makeHome(),
    via,
    services: { drive } as unknown as OperationServices,
    ...(confirmedVia === undefined ? {} : { confirmedVia }),
  });
}

const op = (name: string) => {
  const found = operations.get(name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};

describe("PANT-5011 the owner's Drive operations", () => {
  it('are install-wide, with the scopes and surfaces the wall needs', () => {
    expect(op('drive.status')).toMatchObject({ installWide: true, scopes: ['read'], mutates: false });
    expect(op('drive.files')).toMatchObject({ installWide: true, scopes: ['read_sensitive'], mutates: false });
    expect(op('drive.read')).toMatchObject({ installWide: true, scopes: ['read_sensitive'], mutates: false });
    expect(op('drive.disconnect')).toMatchObject({ installWide: true, scopes: ['admin'], mutates: true });
    expect(op('drive.connect')).toMatchObject({
      installWide: true,
      scopes: ['admin'],
      mutates: true,
      class: 'approval_required',
      surfaces: { cli: true, api: false, mcp: false },
    });
  });

  it('return file names and text only as marked document data', () => {
    for (const name of ['drive.files', 'drive.read', 'drive.status', 'drive.connect']) {
      const paths = untrustedPaths(op(name).output);
      expect(paths.length, name).toBeGreaterThan(0);
      expect(new Set(paths.map((path) => path.source))).toEqual(new Set(['document']));
    }
    expect(untrustedPaths(op('drive.read').output).map((path) => path.path)).toEqual(['name', 'parts']);
  });

  it('connect runs only for a person at the terminal', async () => {
    const drive = fakeDrive();
    const connect = op('drive.connect');
    for (const asked of [ctx(drive, 'api'), ctx(drive, 'mcp'), ctx(drive, 'cli')])
      await expect(connect.handler(asked, {})).rejects.toThrow(/approval-required/);
    expect(drive.connects).toBe(0);
    expect(await connect.handler(ctx(drive, 'cli', 'prompt'), {})).toEqual({
      folders: [CHOSEN],
      left_out: 1,
      next: 'cardea drive files',
    });
    expect(drive.connects).toBe(1);
  });

  it('reads a file of a chosen folder in parts and refuses one outside with fixed text', async () => {
    const read = op('drive.read');
    const first = (await read.handler(ctx(fakeDrive(), 'api'), { file_id: INSIDE.id, from: 0 })) as {
      parts: string[];
      next_from: number | null;
    };
    expect(first.parts.join('')).toHaveLength(60_000);
    expect(first.parts.every((part) => part.length <= 4000)).toBe(true);
    expect(first.next_from).toBe(60_000);
    const rest = (await read.handler(ctx(fakeDrive(), 'api'), { file_id: INSIDE.id, from: 60_000 })) as {
      parts: string[];
      next_from: number | null;
    };
    expect(rest.parts.join('')).toHaveLength(10_000);
    expect(rest.next_from).toBeNull();

    await expect(read.handler(ctx(fakeDrive(), 'api'), { file_id: 'outsideFile01', from: 0 })).rejects.toThrow(
      'That file is not in a folder you chose for Cardea, so Cardea does not read it.',
    );
  });

  it('says so when no Drive is in this process, and hides what else went wrong', async () => {
    const none = createOperationContext({ home: makeHome(), via: 'api', services: {} as OperationServices });
    await expect(op('drive.status').handler(none, {})).rejects.toThrow('Google Drive is not available');
    const broken = { ...fakeDrive(), files: async () => Promise.reject(new Error('token=abc')) };
    await expect(op('drive.files').handler(ctx(broken, 'api'), {})).rejects.toThrow(
      'Google Drive did not answer; nothing changed. Try again.',
    );
  });
});
