// Conformance suite for the `storage` capability (D59, S8.31).
// Every storage adapter must pass this suite: put, get, list, delete, key validation, and dispose.
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';
import { type StorageAdapter, StorageKeyError } from '../../src/contracts/storage.js';

export const storageConformance = defineConformance('storage', (adapter, h: Harness<typeof expect>) => {
  h.it('puts and gets binary and text data', async () => {
    const store = (await adapter()) as StorageAdapter;
    const textBytes = new TextEncoder().encode('hello cardea storage');
    const binBytes = new Uint8Array([0, 1, 2, 254, 255]);

    await store.put('exports/demo/note.txt', textBytes);
    await store.put('recordings/demo/call-1.bin', binBytes);

    const gotText = await store.get('exports/demo/note.txt');
    h.expect(gotText).toBeDefined();
    h.expect(new TextDecoder().decode(gotText)).toBe('hello cardea storage');

    const gotBin = await store.get('recordings/demo/call-1.bin');
    h.expect(gotBin).toBeDefined();
    h.expect(Array.from(gotBin ?? [])).toEqual([0, 1, 2, 254, 255]);
  });

  h.it('returns undefined when getting a missing key', async () => {
    const store = (await adapter()) as StorageAdapter;
    h.expect(await store.get('backups/does-not-exist.db')).toBeUndefined();
  });

  h.it('overwrites an existing key on put', async () => {
    const store = (await adapter()) as StorageAdapter;
    await store.put('backups/r1/manifest.json', new TextEncoder().encode('{"v":1}'));
    await store.put('backups/r1/manifest.json', new TextEncoder().encode('{"v":2}'));

    const got = await store.get('backups/r1/manifest.json');
    h.expect(new TextDecoder().decode(got)).toBe('{"v":2}');
  });

  h.it('lists all entries sorted by key and filters by prefix', async () => {
    const store = (await adapter()) as StorageAdapter;
    await store.put('recordings/r1/b.wav', new Uint8Array([1, 2, 3]));
    await store.put('backups/r1/cardea.db', new Uint8Array([1, 2, 3, 4, 5]));
    await store.put('recordings/r1/a.wav', new Uint8Array([9]));

    const all = await store.list();
    h.expect(all.map((e) => e.key)).toEqual(['backups/r1/cardea.db', 'recordings/r1/a.wav', 'recordings/r1/b.wav']);
    h.expect(all[0]?.size).toBe(5);
    h.expect(typeof all[0]?.updatedAt).toBe('string');

    const recs = await store.list('recordings/r1/');
    h.expect(recs.map((e) => e.key)).toEqual(['recordings/r1/a.wav', 'recordings/r1/b.wav']);

    const empty = await store.list('exports/');
    h.expect(empty).toEqual([]);
  });

  h.it('deletes a key and is idempotent on missing keys', async () => {
    const store = (await adapter()) as StorageAdapter;
    await store.put('exports/r1/out.json', new TextEncoder().encode('{}'));
    h.expect(await store.get('exports/r1/out.json')).toBeDefined();

    await store.delete('exports/r1/out.json');
    h.expect(await store.get('exports/r1/out.json')).toBeUndefined();
    h.expect(await store.list('exports/r1/')).toEqual([]);

    // Deleting again does not throw.
    await store.delete('exports/r1/out.json');
    await store.delete('exports/never-existed.json');
  });

  h.it('rejects invalid and traversal keys', async () => {
    const store = (await adapter()) as StorageAdapter;
    const badKeys = ['', '/leading', 'trailing/', '../escape', 'a/../b', 'a/./b', 'a\\b', 'bad\0key'];
    for (const key of badKeys) {
      await h.expect(store.put(key, new Uint8Array([1]))).rejects.toThrow(StorageKeyError);
      await h.expect(store.get(key)).rejects.toThrow(StorageKeyError);
      await h.expect(store.delete(key)).rejects.toThrow(StorageKeyError);
    }
  });
});
