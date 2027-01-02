// PANT-5011 (D269): the Drive reader reads a file only when it sits in a folder the owner chose, whatever Google
// would hand over. A fake Drive answers through the fetch seam; no request leaves the machine.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createDriveReader, DriveRefusal } from '../../../../src/adapters/drive/google/reader.js';
import { FOLDER_MIME } from '../../../../src/adapters/drive/google/settings.js';

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed?: boolean;
  text?: string;
}

const CHOSEN = 'chosenFolder01';
const files: FakeFile[] = [
  { id: 'chosenFolder01', name: 'Clients', mimeType: FOLDER_MIME, parents: ['driveRoot0001'] },
  { id: 'insideNote001', name: 'Client list', mimeType: 'text/plain', parents: [CHOSEN], text: 'first client' },
  { id: 'subFolder0001', name: 'Older', mimeType: FOLDER_MIME, parents: [CHOSEN] },
  {
    id: 'nestedDoc0001',
    name: 'Old client notes',
    mimeType: 'application/vnd.google-apps.document',
    parents: ['subFolder0001'],
    text: 'nested text',
  },
  { id: 'pictureFile01', name: 'Client logo', mimeType: 'image/png', parents: [CHOSEN] },
  { id: 'binnedFile001', name: 'Client gone', mimeType: 'text/plain', parents: [CHOSEN], trashed: true, text: 'x' },
  { id: 'otherFolder01', name: 'Company', mimeType: FOLDER_MIME, parents: ['driveRoot0001'] },
  { id: 'outsideFile01', name: 'Equity table', mimeType: 'text/plain', parents: ['otherFolder01'], text: 'secret' },
  // Picked by itself in the picker: Google would hand it over, the reader does not.
  { id: 'pickedAlone01', name: 'Spending', mimeType: 'text/plain', parents: [], text: 'spending' },
];

function fakeDrive() {
  const asked: { url: URL; auth: string | null }[] = [];
  let unauthorisedOnce = false;
  const byId = new Map(files.map((file) => [file.id, file]));
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const meta = ({ text: _text, ...file }: FakeFile) => ({ ...file, trashed: file.trashed ?? false });
  const fetchImpl = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization');
    asked.push({ url, auth });
    if (unauthorisedOnce) {
      unauthorisedOnce = false;
      return new Response('{}', { status: 401 });
    }
    const path = url.pathname.replace('/drive/v3/files', '');
    if (path === '') {
      const parent = /^'([^']+)' in parents/.exec(url.searchParams.get('q') ?? '')?.[1];
      return json({ files: files.filter((file) => parent !== undefined && file.parents.includes(parent)).map(meta) });
    }
    const [, id, exported] = path.split('/');
    const file = byId.get(id ?? '');
    if (file === undefined) return new Response('{}', { status: 404 });
    if (exported === 'export' || url.searchParams.get('alt') === 'media')
      return new Response(file.text ?? '', { status: 200 });
    return json(meta(file));
  };
  return {
    asked,
    failNextWithUnauthorised: () => {
      unauthorisedOnce = true;
    },
    fetchImpl,
  };
}

function reader(drive = fakeDrive()) {
  let issued = 0;
  const refused: string[] = [];
  const tokens = {
    get: async () => new Secret(`token-${++issued}`),
    refused: (token: Secret) => refused.push(token.reveal()),
  };
  return {
    drive,
    refused,
    reader: createDriveReader({
      tokens,
      folders: [{ id: CHOSEN, name: 'Clients' }],
      limits: { fetchImpl: drive.fetchImpl },
    }),
  };
}

const signal = new AbortController().signal;
const refusal = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(DriveRefusal);
  return (error as DriveRefusal).reason;
};

describe('PANT-5011 Drive reader: chosen folders only', () => {
  it('reads a file in a chosen folder', async () => {
    const { reader: drive } = reader();
    const read = await drive.read('insideNote001', signal);
    expect(read).toEqual({
      file: { id: 'insideNote001', name: 'Client list', mime: 'text/plain', modified: null, folder: CHOSEN },
      text: 'first client',
      truncated: false,
    });
  });

  it("reads a Google document in a subfolder, through Google's export", async () => {
    const { reader: drive, drive: fake } = reader();
    const read = await drive.read('nestedDoc0001', signal);
    expect(read.text).toBe('nested text');
    expect(read.file.folder).toBe(CHOSEN);
    const exported = fake.asked.find((ask) => ask.url.pathname.endsWith('/nestedDoc0001/export'));
    expect(exported?.url.searchParams.get('mimeType')).toBe('text/plain');
  });

  it('refuses a file outside the chosen folders, and one picked by itself, without reading its text', async () => {
    const { reader: drive, drive: fake } = reader();
    expect(await refusal(drive.read('outsideFile01', signal))).toBe('outside');
    expect(await refusal(drive.read('pickedAlone01', signal))).toBe('outside');
    const contentAsks = fake.asked.filter(
      (ask) => ask.url.pathname.endsWith('/export') || ask.url.searchParams.get('alt') === 'media',
    );
    expect(contentAsks).toEqual([]);
  });

  it('refuses a folder, a kind it does not read, a file in the bin, an unknown id and a malformed id', async () => {
    const { reader: drive, drive: fake } = reader();
    expect(await refusal(drive.read(CHOSEN, signal))).toBe('kind');
    expect(await refusal(drive.read('pictureFile01', signal))).toBe('kind');
    expect(await refusal(drive.read('binnedFile001', signal))).toBe('not_found');
    expect(await refusal(drive.read('noSuchFile001', signal))).toBe('not_found');
    const before = fake.asked.length;
    expect(await refusal(drive.read("x' or 1=1", signal))).toBe('not_found');
    expect(fake.asked.length).toBe(before);
  });

  it('never puts what Drive or a file said in a refusal', async () => {
    const { reader: drive } = reader();
    const error = await drive.read('outsideFile01', signal).catch((thrown: Error) => thrown);
    expect(String((error as Error).message)).not.toMatch(/secret|Equity/);
  });

  it('lists the files of the chosen folders and their subfolders, filtered by name', async () => {
    const { reader: drive } = reader();
    const all = await drive.files(undefined, signal);
    expect(all.map((file) => file.id).sort()).toEqual(['insideNote001', 'nestedDoc0001', 'pictureFile01']);
    expect(all.every((file) => file.folder === CHOSEN)).toBe(true);
    const some = await drive.files('old NOTES', signal);
    expect(some.map((file) => file.id)).toEqual(['nestedDoc0001']);
  });

  it('asks Google with a bearer token only, and tries once more with a new token after a 401', async () => {
    const { reader: drive, drive: fake, refused } = reader();
    fake.failNextWithUnauthorised();
    await drive.read('insideNote001', signal);
    expect(refused).toEqual(['token-1']);
    expect(fake.asked.every((ask) => ask.url.origin === 'https://www.googleapis.com')).toBe(true);
    // The refused request, then the same request again with a new token.
    expect(fake.asked.slice(0, 2).map((ask) => [ask.url.href, ask.auth])).toEqual([
      [fake.asked[0]?.url.href, 'Bearer token-1'],
      [fake.asked[0]?.url.href, 'Bearer token-2'],
    ]);
  });
});
