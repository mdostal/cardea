// PANT-2949. Offline Cardea slice of mdostal/mnemosyne#80. Run with Node 24.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bindMemoryLayers, cardeaManifest } from '../../apps/receptionist/src/adapters/memory/mnemosyne/layers.ts';

const { createMemory, validateManifest } = await import(pathToFileURL(process.argv[2]).href);
validateManifest(cardeaManifest());
const cases = JSON.parse(await readFile(new URL('./cardea-layers.json', import.meta.url), 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'cardea-layers-'));
const bind = bindMemoryLayers('fixture', 'studio');
const open = (id) => createMemory(bind(id).options(root));
try {
  const sources = new Map();
  for (const { id, write, fact } of cases) {
    const { key } = await open(id).remember(id, write, fact);
    sources.set(id, `${key}.md`);
  }
  for (const { id, read, write, query, fact } of cases) {
    const handle = open(id);
    for (const other of cases.filter((item) => item.id !== id)) {
      await assert.rejects(handle.recall(other.id, other.read, other.query), /denied/);
      assert.deepEqual((await handle.recall(id, read, other.query)).hits, []);
    }
    if (id === 'channel-conversations') await assert.rejects(handle.exportLayer(id), /denied/);
    const times = [];
    let relevant = 0;
    let retrieved = 0;
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      const { hits, mode } = await handle.recall(id, read, query);
      times.push(performance.now() - start);
      assert.equal(mode, 'local');
      retrieved += Math.min(hits.length, 1);
      if (hits[0]?.content === fact) relevant++;
      assert.deepEqual(
        hits.map((hit) => hit.content),
        [fact],
      );
      assert.equal(hits[0].provenance.source, sources.get(id));
    }
    times.sort((a, b) => a - b);
    const start = performance.now();
    await handle.remember(id, write, 'Fresh fixture');
    assert.deepEqual(
      (await open(id).recall(id, read, 'Fresh')).hits.map((hit) => hit.content),
      ['Fresh fixture'],
    );
    console.log(
      JSON.stringify({
        id,
        p50: times[49],
        p95: times[94],
        p99: times[98],
        updateMs: performance.now() - start,
        recallAt1: relevant / times.length,
        precisionAt1: relevant / retrieved,
        tokens: 0,
      }),
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
