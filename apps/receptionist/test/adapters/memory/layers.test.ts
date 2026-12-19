import { expect, it, vi } from 'vitest';
import {
  bindMemoryLayers,
  cardeaManifest,
  createMnemosyneMemoryAdapter,
} from '../../../src/adapters/memory/mnemosyne/index.js';
import { createFixtureMnemosyneServer } from '../../support/mnemosyne-fixture.js';

it('binds one SDK boundary per layer, install and receptionist without trusting path components', () => {
  const bind = bindMemoryLayers('../a', 'desk');
  const calendar = bind('personal-calendar').options('/private');
  expect(calendar.root).toMatch(/^\/private\/[a-f0-9]{64}$/);
  expect(calendar.manifest.layers).toEqual([
    expect.objectContaining({ owner: 'cardea', isolationBoundary: 'personal-calendar', backend: 'markdown-file' }),
  ]);
  for (const other of [bindMemoryLayers('../a', 'sales'), bindMemoryLayers('b', 'desk')]) {
    expect(other('personal-calendar').options('/private').root).not.toBe(calendar.root);
  }
  expect(() => bind('scam-forensics' as never)).toThrow('Unknown');
  expect(bind('screening-policies').checkOffer).toBeUndefined();
  expect(cardeaManifest().layers.map(({ id }) => bind(id).name)).toEqual([
    'cardea:personal-calendar',
    'cardea:receptionist-persona',
    'cardea:channel-conversations',
    'cardea:screening-policies',
  ]);
});

it('exposes only a scoped offer check, exclusively to screening', async () => {
  const server = createFixtureMnemosyneServer();
  const recall = vi.fn(async () => ['synthetic warning']);
  const memory = createMnemosyneMemoryAdapter({
    client: server.connect('studio', server.issueKey('studio', ['receptionist:desk'])),
    scopeId: 'desk',
    spaceId: 'studio',
    scamReader: { recall },
  });
  for (const { id } of cardeaManifest().layers) {
    const layer = memory.layer(id);
    expect(layer).toMatchObject({ spaceId: 'studio', scopeId: 'desk' });
    if (id !== 'screening-policies') expect(layer.checkOffer).toBeUndefined();
  }
  expect(recall).not.toHaveBeenCalled();
  expect(await memory.layer('screening-policies').checkOffer?.('offer.example')).toEqual(['synthetic warning']);
  expect(recall).toHaveBeenCalledExactlyOnceWith('scam-forensics', 'check-offer', 'offer.example');
  await memory.close();
});
