// R0.4, R0.16: receptionist isolation at two and six receptionists, and live add in a running
// service without a restart (B6.11).
import { readFileSync } from 'node:fs';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { startService } from '../../src/core/main.js';
import { OPERATOR_TOKEN_KEY, secretsPath } from '../../src/home/token.js';
import type { TypeId } from '../../src/settings/schema.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { bearer, captureLogger } from '../http/support.js';
import { envName } from '../support/adapter-home.js';
import {
  ACCOUNT_KEY,
  MEMORY_KEY,
  MEMORY_OTHER,
  request,
  secretsEnv,
  setupHome,
} from './setup-support.js';

interface Spec {
  slug: string;
  brand: string;
  blurb: string;
  type: TypeId;
  recordAudio: boolean;
  memory: 'memory.builtin' | 'memory.other';
  collection?: string;
  numbers?: { plan: 'local' | 'national'; accountKey: string };
  memoryKey?: string;
}

const SIX: readonly Spec[] = [
  {
    slug: 'desk-one',
    brand: 'Example One',
    blurb: 'First desk.',
    type: 'incoming-calls',
    recordAudio: true,
    memory: 'memory.builtin',
    numbers: { plan: 'local', accountKey: 'sentinel-acct-one-1111' },
  },
  {
    slug: 'desk-two',
    brand: 'Example Two',
    blurb: 'Second desk.',
    type: 'full',
    recordAudio: false,
    memory: 'memory.other',
    collection: 'two-col',
    memoryKey: 'sentinel-mem-two-2222',
  },
  {
    slug: 'desk-three',
    brand: 'Example Three',
    blurb: 'Third desk.',
    type: 'internal-call-centre',
    recordAudio: true,
    memory: 'memory.other',
    collection: 'three-col',
    numbers: { plan: 'national', accountKey: 'sentinel-acct-three-3333' },
    memoryKey: 'sentinel-mem-three-3333',
  },
  {
    slug: 'desk-four',
    brand: 'Example Four',
    blurb: 'Fourth desk.',
    type: 'incoming-calls',
    recordAudio: false,
    memory: 'memory.builtin',
  },
  {
    slug: 'desk-five',
    brand: 'Example Five',
    blurb: 'Fifth desk.',
    type: 'full',
    recordAudio: true,
    memory: 'memory.builtin',
    numbers: { plan: 'local', accountKey: 'sentinel-acct-five-5555' },
  },
  {
    slug: 'desk-six',
    brand: 'Example Six',
    blurb: 'Sixth desk.',
    type: 'internal-call-centre',
    recordAudio: false,
    memory: 'memory.other',
    collection: 'six-col',
    memoryKey: 'sentinel-mem-six-6666',
  },
];

function answersFor(spec: Spec): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {
    slug: spec.slug,
    brand: spec.brand,
    blurb: spec.blurb,
    type: spec.type,
    'recording.audio_default': spec.recordAudio,
    'adapters.memory': spec.memory,
  };
  if (spec.collection !== undefined) out['memory.other.collection'] = spec.collection;
  if (spec.numbers !== undefined) {
    out['adapters.numbers'] = 'numbers.alpha';
    out['numbers.alpha.plan'] = spec.numbers.plan;
  }
  return out;
}

function secretsFor(spec: Spec): Record<string, Secret> | undefined {
  const entries: Record<string, Secret> = {};
  if (spec.numbers !== undefined) entries[ACCOUNT_KEY] = Secret.of(spec.numbers.accountKey);
  if (spec.memoryKey !== undefined) entries[MEMORY_KEY] = Secret.of(spec.memoryKey);
  return Object.keys(entries).length > 0 ? entries : undefined;
}

describe('R0.4, R0.16 wizard: isolation', { timeout: 120_000 }, () => {
  it('six receptionists stay separate', async () => {
    const h = setupHome([MEMORY_OTHER]);

    const createOne = async (spec: Spec, first: boolean) => {
      const req = request(answersFor(spec), secretsFor(spec));
      const res = first
        ? await h.services.initInstance(h.home, req)
        : await h.services.createReceptionist(h.home, req);
      expect(res).toMatchObject({ ok: true, slug: spec.slug, problems: [] });
    };

    const assertSeparate = async (specs: readonly Spec[]) => {
      const registry = await openSystemStore(h.home);
      const stores = new ReceptionistStores(h.home, registry);
      const ids = new Map<string, string>();
      try {
        const rows = await registry.listReceptionists();
        expect(rows.map((r) => r.slug).sort()).toEqual(specs.map((s) => s.slug).sort());
        for (const row of rows) ids.set(row.slug, row.id);
        // Every receptionist has a distinct id.
        expect(new Set(ids.values()).size).toBe(specs.length);

        // Each receptionist's own database holds only its own id and its own settings.
        for (const spec of specs) {
          const store = await stores.get(spec.slug);
          expect(store.receptionistId).toBe(ids.get(spec.slug));
          const profile = await store.get<{ brand: string; blurb: string }>('select brand, blurb from profile');
          expect(profile).toEqual({ brand: spec.brand, blurb: spec.blurb });

          const settings = await h.settings(spec.slug);
          expect(settings.type).toBe(spec.type);
          expect(settings.recording.audio_default).toBe(spec.recordAudio);
          expect(settings.adapters.memory?.id).toBe(spec.memory);
          if (spec.collection !== undefined) {
            expect(settings.adapters.memory?.settings).toEqual({ collection: spec.collection });
          }
          if (spec.numbers !== undefined) {
            expect(settings.adapters.numbers).toEqual({
              id: 'numbers.alpha',
              settings: { plan: spec.numbers.plan },
            });
          } else {
            expect(settings.adapters.numbers).toBeNull();
          }
        }
      } finally {
        await stores.closeAll();
        await registry.close();
      }

      // Secrets are scoped per receptionist slug; no cross-read.
      const envLines = secretsEnv(h.home).split('\n');
      for (const spec of specs) {
        if (spec.numbers !== undefined) {
          expect(envLines).toContain(`${envName(`${spec.slug}/numbers.alpha/ACCOUNT_KEY`)}=${spec.numbers.accountKey}`);
        }
        if (spec.memoryKey !== undefined) {
          expect(envLines).toContain(`${envName(`${spec.slug}/memory.other/ACCESS_KEY`)}=${spec.memoryKey}`);
        }
      }
    };

    // First two receptionists.
    await createOne(SIX[0], true);
    await createOne(SIX[1], false);
    await assertSeparate(SIX.slice(0, 2));

    // Add four more to reach six.
    for (const spec of SIX.slice(2)) {
      await createOne(spec, false);
    }
    await assertSeparate(SIX);

    // Writing to one receptionist's settings does not cross-write any of the other five.
    const beforeRevisions = new Map<string, number>();
    for (const spec of SIX) {
      const view = await h.services.showSettings(h.home, spec.slug as Slug);
      expect(view.ok).toBe(true);
      if (view.ok) beforeRevisions.set(spec.slug, view.revision);
    }

    const updated = await h.services.setSetting(
      h.home,
      { slug: 'desk-one' as Slug, key: 'type', value: 'full' },
      { actor: 'operator', via: 'cli' },
    );
    expect(updated).toMatchObject({ ok: true, changed: true, revision: (beforeRevisions.get('desk-one') ?? 0) + 1 });
    expect((await h.settings('desk-one')).type).toBe('full');

    for (const spec of SIX) {
      if (spec.slug === 'desk-one') continue;
      const view = await h.services.showSettings(h.home, spec.slug as Slug);
      expect(view).toMatchObject({ ok: true, revision: beforeRevisions.get(spec.slug) });
      expect((await h.settings(spec.slug)).type).toBe(spec.type);
    }
  });

  it('add is live', async () => {
    const h = setupHome([MEMORY_OTHER]);
    const init = await h.services.initInstance(h.home, request(answersFor(SIX[0]), secretsFor(SIX[0])));
    expect(init).toMatchObject({ ok: true, slug: 'desk-one', problems: [] });

    const token =
      readFileSync(secretsPath(h.home), 'utf8').match(new RegExp(`^${OPERATOR_TOKEN_KEY}=(.+)$`, 'm'))?.[1] ?? '';
    expect(token).not.toBe('');

    const service = await startService({
      home: h.home,
      env: {},
      logger: captureLogger().log,
      config: { operator: { host: '127.0.0.1', port: 0 } },
    });
    try {
      const statusBefore = await service.listeners.operator.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: bearer(token),
      });
      expect(statusBefore.statusCode).toBe(200);
      expect(statusBefore.json()).toEqual({
        receptionists: [{ slug: 'desk-one', brand: 'Example One', state: 'ready' }],
      });

      // Add a second receptionist while the service is running, without a restart.
      const added = await h.services.createReceptionist(h.home, request(answersFor(SIX[1]), secretsFor(SIX[1])));
      expect(added).toMatchObject({ ok: true, slug: 'desk-two', problems: [] });

      const statusAfter = await service.listeners.operator.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: bearer(token),
      });
      expect(statusAfter.statusCode).toBe(200);
      expect(statusAfter.json()).toEqual({
        receptionists: [
          { slug: 'desk-one', brand: 'Example One', state: 'ready' },
          { slug: 'desk-two', brand: 'Example Two', state: 'ready' },
        ],
      });
    } finally {
      await service.close();
    }
  });
});
