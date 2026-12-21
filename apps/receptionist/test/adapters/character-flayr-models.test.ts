import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fakeFlayr, install } from './flayr-fake.js';

// A minimal binary glTF 2.0 with the VRM extension: header plus one JSON chunk.
function glb(name: string) {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, extensionsUsed: ['VRMC_vrm'], name }));
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + padded.length, 8);
  head.writeUInt32LE(padded.length, 12);
  head.write('JSON', 16, 'ascii');
  return Buffer.concat([head, padded]);
}

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function model(files: Record<string, Buffer>, path: string, bytes: Buffer, overrides: object = {}) {
  files[path] = bytes;
  return {
    role: 'model',
    approved: true,
    url: `https://images.example${path}`,
    format: 'vrm',
    bytes: bytes.length,
    sha256: sha(bytes),
    ...overrides,
  };
}

it('PANT-3083 imports an approved VRM into models/ after checking its size and SHA-256', async () => {
  const { assets, files } = fakeFlayr();
  const vrm = glb('approved');
  const other = glb('other');
  assets.push(
    model(files, '/approved', vrm),
    model(files, '/approved-again', vrm),
    model(files, '/draft', glb('draft'), { approved: false }),
    model(files, '/wrong-hash', other, { sha256: 'a'.repeat(64) }),
    model(files, '/wrong-size', other, { bytes: other.length + 1 }),
    model(files, '/no-hash', other, { sha256: null }),
    model(files, '/unknown-format', other, { format: 'fbx' }),
  );
  const { read, preview, apply } = await install();
  const installed = read();
  expect(installed?.manifest.models).toEqual([{ format: 'vrm', path: 'models/model-1.vrm' }]);
  const dir = join(installed?.dir ?? '', 'models');
  expect(readdirSync(dir)).toEqual(['model-1.vrm']);
  expect(readFileSync(join(dir, 'model-1.vrm')).equals(vrm)).toBe(true);

  // Running the import again keeps the one file.
  expect(await preview()).toBe('No changes.');
  expect(await apply()).toMatchObject({ changed: [] });
  expect(readdirSync(dir)).toEqual(['model-1.vrm']);
});

it('PANT-3083 refresh shows a replaced model and swaps the file', async () => {
  const { assets, files } = fakeFlayr();
  assets.push(model(files, '/first', glb('first')));
  const { read, preview, apply } = await install();
  const second = glb('second');
  assets.splice(assets.length - 1, 1, model(files, '/second', second, { format: 'glb' }));
  expect(await preview()).toMatch(/3D models changed/);
  expect(await apply()).toMatchObject({ changed: expect.arrayContaining(['models']) });
  const installed = read();
  expect(installed?.manifest.models).toEqual([{ format: 'glb', path: 'models/model-1.glb' }]);
  const dir = join(installed?.dir ?? '', 'models');
  expect(readdirSync(dir)).toEqual(['model-1.glb']);
  expect(readFileSync(join(dir, 'model-1.glb')).equals(second)).toBe(true);
});
