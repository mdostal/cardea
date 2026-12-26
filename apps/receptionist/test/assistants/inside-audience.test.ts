// PANT-3339 (D108): an inside role answers the team only. It is never given a public line: a phone number or a
// text channel open to guests is refused, and a role that has one is not made inside. Whatever reaches it anyway
// is not verified as inside, so an unknown caller gets only what a guest may hear. Invented text only.
import { firstNumberLimits, type KnowledgeNodeInput } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { createAccountsProvider } from '../../src/answers/accounts-provider.js';
import { publicReachRefusal, walledOutside } from '../../src/assistants/audience.js';
import { readAssistants } from '../../src/assistants/store.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { levelSearchFor, readableLevelIds } from '../../src/knowledge/public-knowledge.js';
import type { ChannelRow, OperationServices } from '../../src/operations/types.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { answering, HOURS, HOURS_QUESTION, say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };
const atTerminal = {
  ...person,
  isTerminal: true,
  ask: async (text: string) => /^Type "(.+?)"/.exec(text)?.[1] ?? 'yes',
};

/** What only the team may know, filed at a level an inside role is granted. */
const CODENAME = 'Bluebird';
const LAUNCH = `The spring launch is called ${CODENAME}.`;
const contactId = `ct_${'a'.repeat(24)}`;
const vouched = { contactId, assurance: 'verified' } as const;
const ALL = ['public', 'role', 'receptionist', 'private'];

async function ok(h: SettingsHome, argv: string[], how: typeof person = person): Promise<string> {
  const result = await h.run(argv, how);
  expect(result.err, argv.join(' ')).toBe('');
  return result.out;
}

/** The public lines a test home reports, and every call that would open one. */
function reach(home: { number?: string; channels?: ChannelRow[] } = {}) {
  const calls: string[] = [];
  const services = (): Partial<OperationServices> => ({
    phoneNumbers: {
      search: async () => Promise.reject(new Error('nobody searches here')),
      buy: async (_h, s, wanted) => {
        calls.push(`buy ${s}`);
        return { e164: wanted.e164, how: 'bought' };
      },
      bind: async (_h, s) => {
        calls.push(`bind ${s}`);
        return { e164: '+12025550143', bound: 'now' };
      },
    },
    existingNumbers: {
      line: async () => (home.number === undefined ? {} : { e164: home.number }),
      carrierOwns: async () => false,
    },
    channels: {
      list: async (_h: unknown, s: string) => ({
        ok: true,
        receptionist: s,
        channels: home.channels ?? [],
        labels: {},
      }),
      audience: async (_h: unknown, input: { slug: string; adapter: string; audience: string }) => {
        calls.push(`audience ${input.slug} ${input.adapter} ${input.audience}`);
        return { ok: true, receptionist: input.slug, adapter: input.adapter, changed: true, revision: 1, lines: [] };
      },
    } as unknown as NonNullable<OperationServices['channels']>,
  });
  return { calls, services };
}

/** `team` is an inside role answered by Bo. */
async function insideTeam(lines: ReturnType<typeof reach>) {
  const h = await settingsHome({ services: lines.services });
  await h.add('team');
  await ok(h, ['assistants', 'set', 'bo', '--name', 'Bo']);
  await ok(h, ['roles', 'assign', 'team', '--audience', 'inside', '--default', 'bo']);
  return h;
}

describe('the wall for one conversation (PANT-3339)', () => {
  it('verifies an inside role as inside only on a path only the operator talks to', () => {
    expect(walledOutside('inside', 'guests')).toBe(true);
    expect(walledOutside('inside', 'operator_only')).toBe(false);
    expect(walledOutside('outside', 'guests')).toBe(false);
    expect(walledOutside('outside', 'operator_only')).toBe(false);
  });

  it('reads no internal level off that path, whatever the role is granted', async () => {
    const a = await answering('guests');
    await a.add(
      {
        id: 'kn-launch',
        title: 'Launch',
        body: LAUNCH,
        kind: 'info',
        props: { level: 'receptionist' },
        visibility: 'private',
      },
      {
        id: 'kn-account',
        title: 'Account',
        body: 'Gold plan.',
        kind: 'info',
        props: { level: 'role' },
        visibility: 'private',
        contactId,
      },
    );
    await a.knowledge.store.run("update settings set document=json_set(document,'$.knowledge',json(?))", [
      JSON.stringify({ levels: ALL }),
    ]);
    // Without the wall the same grant reads the launch: the wall is what keeps it out.
    expect((await levelSearchFor(a.knowledge.store, 'guests')('launch', vouched)).map((e) => e.body)).toEqual([LAUNCH]);
    const walled = levelSearchFor(a.knowledge.store, 'guests', { outsideOnly: true });
    for (const words of ['launch', 'account']) expect(await walled(words, vouched), words).toEqual([]);
    expect([...(await readableLevelIds(a.knowledge.store, 'guests', { outsideOnly: true }))]).toEqual(['public']);
  });

  it('looks up no account values off that path', async () => {
    const reads: string[] = [];
    const account = createAccountsProvider({
      settings: async () => ({
        type: 'internal-call-centre',
        level: 'responding',
        knowledge: { levels: ['role'] },
        response_rules: { may_respond: true, accounts: { version: 1, min_assurance: 'verified', keys: ['plan'] } },
      }),
      memory: {
        get: async (key) => {
          reads.push(key);
          return 'Gold';
        },
      },
      outsideOnly: true,
    });
    expect(await account.isActive()).toBe(false);
    expect(await account.contextFor(vouched, () => {})).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('an unknown caller reaching an inside role gets nothing internal', async () => {
    const h = await insideTeam(reach());
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('team', 'screening', { version: 1, ...screening });
    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    try {
      const graph = createSqliteGraphStorage(await stores.get(slug('team')));
      const nodes: (KnowledgeNodeInput & { props: Record<string, string> })[] = [
        { ...HOURS, props: {} },
        {
          id: 'kn-launch',
          kind: 'info',
          title: 'Opening hours launch',
          body: LAUNCH,
          visibility: 'private',
          props: { level: 'receptionist' },
        },
      ];
      for (const node of nodes) {
        await graph.putNode({
          ...node,
          provenance: 'operator',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        });
      }
    } finally {
      await stores.closeAll();
      await system.close();
    }
    const set = ['settings', 'set', 'team'];
    await ok(h, [...set, 'recording.audio_default', 'false']);
    await ok(h, [...set, 'type', 'full']);
    await ok(h, [...set, 'knowledge.levels', 'public,receptionist']);
    await ok(h, ['settings', 'rules', 'set', 'team', 'answers', '--never-say', 'money back']);
    await ok(h, [...set, 'level', 'responding']);
    await ok(h, [...set, 'response_rules.may_respond', 'true']);

    /** What the model was handed for one question on a path with this audience. */
    const asked = async (audience?: 'operator_only') => {
      const llm = recordingModel([say('Weekdays from nine to five.')]);
      const opened = h.mechanism.open(h.home);
      onCleanup(() => opened.close());
      const runtime = await openReceptionistRuntime({
        home: h.home,
        slug: slug('team'),
        runtime: opened,
        registry: h.mechanism.registry,
        settings: storedSettings,
        path: {
          channelId: 'channel.console',
          runtimeId: 'test',
          runtimeAudioRecording: false,
          ...(audience === undefined ? {} : { audience }),
        },
        limits: firstNumberLimits,
        llm,
      });
      onCleanup(() => runtime.close());
      const live = await runtime.host.begin({
        channelSessionRef: 'test',
        contact: consoleContact(runtime.salt, 'caller'),
      });
      const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: HOURS_QUESTION, origin: 'party' }] };
      for await (const _event of live.handler(turn as never, live.signal));
      await live.finish({ how: 'hangup' } as never);
      expect(llm.requests.length).toBeGreaterThan(0);
      return JSON.stringify(llm.requests.map((r) => r.input));
    };

    // An unknown caller on a path guests reach: the public entry answers, the team's entry never reaches the model.
    const outside = await asked();
    expect(outside).toContain(HOURS.body);
    expect(outside).not.toContain(CODENAME);
    // The operator's own console is verified as inside: the same role reads what it is granted there.
    expect(await asked('operator_only')).toContain(CODENAME);
  });
});

describe('no public line for an inside role (PANT-3339)', () => {
  it('refuses a phone number: buying, binding or bringing an existing one', async () => {
    const lines = reach();
    const h = await insideTeam(lines);
    for (const argv of [
      ['numbers', 'buy', 'team', '+12025550143', '--country', 'US'],
      ['numbers', 'bind', 'team'],
      ['numbers', 'existing', 'add', 'team', '+12025550188'],
    ]) {
      const refused = await h.run(argv, atTerminal);
      expect(refused.code, argv.join(' ')).not.toBe(0);
      expect(refused.err, argv.join(' ')).toMatch(/team is an inside role: it answers the team only/);
    }
    expect(lines.calls).toEqual([]);
    // An outside role is given one as before.
    expect((await h.run(['numbers', 'bind', 'studio'], atTerminal)).err).toBe('');
    expect(lines.calls).toEqual(['bind studio']);
  });

  it('refuses opening one of its text channels to guests, and still narrows one', async () => {
    const lines = reach();
    const h = await insideTeam(lines);
    const refused = await h.run(['channels', 'audience', 'team', 'channel.slack', 'guests'], atTerminal);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(/inside role.*opening channel\.slack.* to guests is refused/);
    expect(lines.calls).toEqual([]);
    expect((await h.run(['channels', 'audience', 'team', 'channel.slack', 'operator_only'], person)).err).toBe('');
    expect(lines.calls).toEqual(['audience team channel.slack operator_only']);
  });

  it('does not make a role inside while it has a phone number or serves guests', async () => {
    const guests: ChannelRow = {
      adapter: 'channel.slack',
      kind: 'message',
      audience: 'guests',
      state: 'not_started',
      sessions_today: 0,
    };
    const lines = reach({ number: '+12025550143', channels: [guests] });
    const h = await settingsHome({ services: lines.services });
    await ok(h, ['assistants', 'set', 'bo', '--name', 'Bo']);
    const refused = await h.run(['roles', 'assign', 'studio', '--audience', 'inside', '--default', 'bo'], person);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(
      /studio cannot be made an inside role while it has a phone number and it serves guests on channel\.slack/,
    );
    expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'studio')?.audience).toBe('outside');
    expect(publicReachRefusal('studio', { guestChannels: [] })).toBeNull();
  });
});
