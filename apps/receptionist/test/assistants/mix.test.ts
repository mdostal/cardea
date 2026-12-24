// PANT-3359 (D108): several assistants on one role. The weighted pick with a seeded picker, the same assistant
// for a returning person, what a mix may hold, the call record of the pick and the comparison on fixture calls.

import { describe, expect, it } from 'vitest';
import { COMPARE_MIN_CALLS, compareAssistants } from '../../src/assistants/compare.js';
import { pickAssistant, pickByWeight, type RolePairing, seededRandom } from '../../src/assistants/model.js';
import { assistantForCall, readAssistants, writeAssistant, writePairing } from '../../src/assistants/store.js';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import type { CallOutcome } from '../../src/contracts/index.js';
import { assistantsCompareOperation } from '../../src/operations/ops/assistants.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';

const person = { confirm: async () => true };

const mixed = (weights: Record<string, number>, keepPerContact = true): RolePairing => ({
  role: 'studio',
  audience: 'outside',
  defaultAssistant: 'ada',
  allowed: ['bo', 'cy'],
  derived: false,
  mix: { weights, keepPerContact },
});

/** Opens the role's own database for the length of `use`. */
async function withRoleStore<T>(
  h: SettingsHome,
  use: (store: Awaited<ReturnType<ReceptionistStores['get']>>) => Promise<T>,
): Promise<T> {
  const registry = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, registry);
  try {
    return await use(await stores.get(slug('studio')));
  } finally {
    await stores.closeAll();
    await registry.close();
  }
}

async function threeAssistants(h: SettingsHome): Promise<void> {
  for (const [s, name] of [
    ['ada', 'Ada'],
    ['bo', 'Bo'],
    ['cy', 'Cy'],
  ] as const) {
    await writeAssistant(h.home, { slug: s, name, personality: {}, character: null });
  }
}

describe('the weighted pick', () => {
  it('holds the weights over many calls with a seeded picker', () => {
    const random = seededRandom(3359);
    const counts: Record<string, number> = { ada: 0, bo: 0, cy: 0 };
    const calls = 20_000;
    for (let i = 0; i < calls; i += 1) {
      const pick = pickAssistant(mixed({ ada: 60, bo: 30, cy: 10 }), { random });
      expect(pick.from).toBe('mix');
      counts[pick.assistant] = (counts[pick.assistant] ?? 0) + 1;
    }
    expect((counts.ada ?? 0) / calls).toBeCloseTo(0.6, 1);
    expect((counts.bo ?? 0) / calls).toBeCloseTo(0.3, 1);
    expect((counts.cy ?? 0) / calls).toBeCloseTo(0.1, 1);
    // The same seed gives the same picks.
    const again = seededRandom(7);
    const replay = seededRandom(7);
    const weights = { ada: 1, bo: 1, cy: 1 };
    for (let i = 0; i < 50; i += 1) expect(pickByWeight(weights, again)).toBe(pickByWeight(weights, replay));
  });

  it('lets what brought the call win, refuses one off the list and keeps a returning person', () => {
    const random = seededRandom(1);
    const p = mixed({ ada: 1, bo: 1 });
    expect(pickAssistant(p, { requested: 'cy', random })).toEqual({ assistant: 'cy', from: 'requested' });
    expect(pickAssistant(p, { requested: 'zed', random })).toEqual({
      assistant: 'ada',
      from: 'default',
      refused: 'zed',
    });
    expect(pickAssistant(p, { kept: 'bo', random })).toEqual({ assistant: 'bo', from: 'returning' });
    // One no longer in the mix is not kept; nor is anyone when the role varies it.
    expect(pickAssistant(p, { kept: 'cy', random }).from).toBe('mix');
    expect(pickAssistant(mixed({ ada: 1, bo: 1 }, false), { kept: 'bo', random }).from).toBe('mix');
    // A role without a mix answers with its default.
    const { mix: _m, ...single } = p;
    expect(pickAssistant(single, { random })).toEqual({ assistant: 'ada', from: 'default' });
  });
});

describe('the store', () => {
  it('refuses a mix with an assistant off the list, a bad weight or a different voice or look', async () => {
    const h = await settingsHome();
    await threeAssistants(h);
    const base = { role: 'studio', audience: 'outside' as const, defaultAssistant: 'ada', allowed: ['bo'] };
    await expect(
      writePairing(h.home, { ...base, mix: { weights: { ada: 1, cy: 1 }, keepPerContact: true } }),
    ).rejects.toMatchObject({ code: 'bad_mix' });
    await expect(
      writePairing(h.home, { ...base, mix: { weights: { ada: 1, bo: 101 }, keepPerContact: true } }),
    ).rejects.toMatchObject({ code: 'bad_mix' });
    importCharacterFromFolder(h.home as never, slug('studio') as never, defaultCharacterDir(), {
      adapter: 'default',
      source: 'default',
    });
    await writeAssistant(h.home, { slug: 'bo', name: 'Bo', personality: {}, character: 'default' });
    await expect(
      writePairing(h.home, { ...base, mix: { weights: { ada: 1, bo: 1 }, keepPerContact: true } }),
    ).rejects.toMatchObject({ code: 'bad_mix' });
    await writeAssistant(h.home, { slug: 'bo', name: 'Bo', personality: {}, character: null });
    await writePairing(h.home, { ...base, mix: { weights: { ada: 3, bo: 1 }, keepPerContact: false } });
    expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'studio')?.mix).toEqual({
      weights: { ada: 3, bo: 1 },
      keepPerContact: false,
    });
  });

  it('gives a returning person the same assistant and records the pick on the call', async () => {
    const h = await settingsHome();
    await threeAssistants(h);
    await writePairing(h.home, {
      role: 'studio',
      audience: 'outside',
      defaultAssistant: 'ada',
      allowed: ['bo', 'cy'],
      mix: { weights: { ada: 1, bo: 1, cy: 1 }, keepPerContact: true },
    });
    await withRoleStore(h, async (store) => {
      // Without a call to pick for the role gives its default, every time.
      expect((await assistantForCall(h.home, 'studio'))?.from).toBe('default');

      const random = seededRandom(42);
      const first = await assistantForCall(h.home, 'studio', undefined, { contactId: 'c1', picks: store, random });
      expect(first?.from).toBe('mix');
      // Every read in the same call gets the same assistant.
      for (let i = 0; i < 10; i += 1) {
        const same = await assistantForCall(h.home, 'studio', undefined, { contactId: 'c1', picks: store, random });
        expect(same?.assistant.slug).toBe(first?.assistant.slug);
      }
      await recordCall(store, {
        callId: 'call-1',
        contactId: 'c1',
        outcome: { kind: 'ended', why: 'completed' },
        endedAt: '2026-12-01T10:02:00.000Z',
        summary: '',
        facts: {
          startedAt: '2026-12-01T10:00:00.000Z',
          channelId: 'channel.console',
          runtimeId: 'test',
          modelId: 'toy',
          rulesHash: 'h',
          counters: {},
          recordingState: 'on',
          turns: [],
          assistant: { assistant: first?.assistant.slug ?? '', from: 'mix', contactId: 'c1' },
        },
      });
      const row = await store.get<{ assistant: string; assistant_from: string }>(
        "select assistant, assistant_from from calls where id = 'call-1'",
      );
      expect(row).toEqual({ assistant: first?.assistant.slug, assistant_from: 'mix' });

      // The next call of the same person meets the same assistant, many times over.
      for (let i = 0; i < 20; i += 1) {
        const back = await assistantForCall(h.home, 'studio', undefined, {
          contactId: 'c1',
          picks: store,
          random,
          now: Date.now() + 7 * 60 * 60 * 1000,
        });
        expect(back?.assistant.slug).toBe(first?.assistant.slug);
        expect(back?.from).toBe('returning');
      }
      // A named assistant still wins.
      expect((await assistantForCall(h.home, 'studio', 'cy', { contactId: 'c1', picks: store }))?.from).toBe(
        'requested',
      );
    });

    // With the setting to vary it, the same person may meet another.
    await writePairing(h.home, {
      role: 'studio',
      audience: 'outside',
      defaultAssistant: 'ada',
      allowed: ['bo', 'cy'],
      mix: { weights: { ada: 1, bo: 1, cy: 1 }, keepPerContact: false },
    });
    await withRoleStore(h, async (store) => {
      await store.run('update assistant_picks set open = 0');
      const seen = new Set<string>();
      const random = seededRandom(9);
      for (let i = 0; i < 30; i += 1) {
        await store.run('update assistant_picks set open = 0');
        const pick = await assistantForCall(h.home, 'studio', undefined, { contactId: 'c1', picks: store, random });
        expect(pick?.from).toBe('mix');
        seen.add(pick?.assistant.slug ?? '');
      }
      expect(seen.size).toBeGreaterThan(1);
    });
  });
});

describe('the comparison', () => {
  it('counts calls, score, outcomes, length and hang-ups per assistant, and says when there are too few', async () => {
    const h = await settingsHome();
    await withRoleStore(h, async (store) => {
      expect((await compareAssistants(store, 'studio')).verdict).toMatch(/No calls/);
      let n = 0;
      const call = async (
        assistant: string,
        from: 'mix' | 'requested',
        outcome: CallOutcome,
        seconds: number,
        score?: number,
      ) => {
        n += 1;
        const callId = `call-${n}`;
        const start = Date.parse('2026-12-01T10:00:00.000Z') + n * 3_600_000;
        await recordCall(store, {
          callId,
          contactId: `c${n}`,
          outcome,
          endedAt: new Date(start + seconds * 1000).toISOString(),
          summary: '',
          facts: {
            startedAt: new Date(start).toISOString(),
            channelId: 'channel.console',
            runtimeId: 'test',
            modelId: 'toy',
            rulesHash: 'h',
            counters: {},
            recordingState: 'on',
            turns: [],
            assistant: { assistant, from, contactId: `c${n}` },
          },
        });
        if (score !== undefined) {
          await store.run(
            "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, ?, 'toy', ?, '{}')",
            [callId, score, new Date(start).toISOString()],
          );
        }
      };
      await call('ada', 'mix', { kind: 'forwarded', targetId: 'desk', mode: 'cold', reached: 'yes' }, 60, 80);
      await call('ada', 'mix', { kind: 'message_taken', messageId: 'message-2', why: 'no_fit' }, 120, 90);
      await call('ada', 'requested', { kind: 'ended', why: 'caller_hung_up' }, 30);
      await call('bo', 'mix', { kind: 'ended', why: 'caller_hung_up' }, 10, 40);

      const all = await compareAssistants(store, 'studio');
      expect(all.assistants).toEqual([
        {
          assistant: 'ada',
          calls: 3,
          fromMix: 2,
          score: 85,
          scoredCalls: 2,
          outcomes: { forwarded: 1, messageTaken: 1, ended: 1 },
          averageSeconds: 70,
          hangUps: 1,
          enoughCalls: false,
        },
        {
          assistant: 'bo',
          calls: 1,
          fromMix: 1,
          score: 40,
          scoredCalls: 1,
          outcomes: { forwarded: 0, messageTaken: 0, ended: 1 },
          averageSeconds: 10,
          hangUps: 1,
          enoughCalls: false,
        },
      ]);
      expect(all.verdict).toBe(`Too few calls to tell: ada has 3, bo has 1; each needs at least ${COMPARE_MIN_CALLS}.`);
      // Only the calls the mix picked for.
      expect((await compareAssistants(store, 'studio', { fromMixOnly: true })).assistants[0]?.calls).toBe(2);
      expect((await compareAssistants(store, 'studio', { since: '2026-12-01T13:30:00.000Z' })).verdict).toMatch(
        /Only bo/,
      );

      for (let i = 0; i < COMPARE_MIN_CALLS; i += 1) {
        await call('ada', 'mix', { kind: 'ended', why: 'completed' }, 60);
        await call('bo', 'mix', { kind: 'ended', why: 'completed' }, 60);
      }
      expect((await compareAssistants(store, 'studio')).verdict).toMatch(/too few scored/);
    });
  });
});

describe('the operations', () => {
  it('sets a mix at the terminal and compares over the CLI', async () => {
    const h = await settingsHome();
    const run = async (...argv: string[]) => {
      const r = await h.run(argv, person);
      expect(r.err, argv.join(' ')).toBe('');
      return r.out;
    };
    await run('assistants', 'set', 'ada', '--name', 'Ada');
    await run('assistants', 'set', 'bo', '--name', 'Bo');
    await run(
      'roles',
      'assign',
      'studio',
      '--audience',
      'outside',
      '--default',
      'ada',
      '--allow',
      'bo',
      '--pick',
      'mix',
      '--weight',
      'ada=70',
      '--weight',
      'bo=30',
      '--keep',
      'no',
    );
    expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'studio')?.mix).toEqual({
      weights: { ada: 70, bo: 30 },
      keepPerContact: false,
    });
    // A weight for an assistant off the list is refused.
    const refused = await h.run(
      ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--pick', 'mix', '--weight', 'bo=1'],
      person,
    );
    expect(refused.code).not.toBe(0);
    expect(await run('assistants', 'compare', 'studio')).toMatch(/No calls/);
    expect(assistantsCompareOperation.description).toContain(`under ${COMPARE_MIN_CALLS} per assistant`);
  });
});
