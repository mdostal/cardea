// PANT-3537 (L6, L7): the deep thinker through the receptionist as `cardea start` builds it. With nothing chosen it
// runs on every path when the talking model's company has a stronger one; "quick" switches it off; a deep model of
// another company is opened with that company's own key. Only the models are fakes; every name is invented.
import {
  type AdapterDescriptor,
  firstNumberLimits,
  type LlmAdapter,
  type LlmRequest,
  secretKey,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import type { AdapterMechanism } from '../../src/core/main.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from '../../src/core/receptionist-runtime.js';
import { readThinking } from '../../src/core/thinking.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { runTurn } from '../support/record-events.js';
import { partyTurn } from './support.js';

const person = { confirm: async () => true };
const OFFER = 'We would give you ten percent on every client you send us. Would you take that?';
const usage = { inputTokens: 1, outputTokens: 1 };

type Path = ReceptionistRuntimeDeps['path'];
const PATHS: Record<string, Path> = {
  typed: { channelId: 'channel.console', channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
  'browser voice': {
    channelId: 'channel.local',
    audience: 'operator_only',
    runtimeId: 'voice_runtime.livekit',
    runtimeAudioRecording: false,
  },
  phone: {
    channelId: 'channel.phone-telnyx',
    runtimeId: 'voice_runtime.carrier_speech',
    runtimeAudioRecording: false,
  },
  meeting: {
    channelId: 'channel.console',
    runtimeId: 'meeting',
    runtimeAudioRecording: false,
    meeting: {
      facts: () => ({ id: 'meet-1', leaveReason: null, companion: [] }),
      recordAudio: false,
      openingLine: () => 'Hello, this is Example Studio.',
      wrap: (inner: unknown) => inner,
      mayForward: false,
    } as unknown as NonNullable<Path['meeting']>,
  },
};

const NOTES = {
  about: 'a referral offer',
  ask: ['Who looks after them?'],
  reply: 'It depends.',
  avoid: '',
  enough: false,
  sources: [],
};

/** Answers a turn as the front and a job as the deep model, and keeps what each was asked. */
function models() {
  const front: LlmRequest<unknown>[] = [];
  const deep: { model: string; req: LlmRequest<unknown> }[] = [];
  const deepLlm = (id: string, model: string): LlmAdapter => ({
    id,
    model,
    async generate<T>(req: LlmRequest<T>) {
      deep.push({ model: `${id}/${model}`, req });
      const found = req.schema.safeParse(NOTES);
      const value = found.success ? found.data : req.schema.parse({ found: true, answer: 'It depends.' });
      return { value, usage, finishReason: 'stop' as const, model };
    },
  });
  const talking: LlmAdapter = {
    id: 'llm.google',
    model: 'gemini-3.6-flash',
    async generate<T>(req: LlmRequest<T>) {
      front.push(req);
      const turn = { say: 'I would like to understand it first. Is that all right?', action: null, facts: {} };
      const value = [turn, { ...turn, pitch: true }, { summary: 'An offer.' }, { changes: [] }]
        .map((one) => req.schema.safeParse(one))
        .find((one) => one.success)?.data as T;
      return { value, usage, finishReason: 'stop' as const, model: 'gemini-3.6-flash' };
    },
    withModel: (model) => deepLlm('llm.google', model),
  };
  return { front, deep, deepLlm, talking };
}

type Home = Awaited<ReturnType<typeof settingsHome>>;

async function talkOnce(h: Home, llm: LlmAdapter, path: Path, registry: AdapterMechanism['registry']) {
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime: opened,
    registry,
    settings: storedSettings,
    path,
    limits: firstNumberLimits,
    llm,
    warn: () => {},
  });
  onCleanup(() => app.close());
  const contact = consoleContact(app.salt, 'caller');
  const session = await app.host.begin({ channelSessionRef: 'layered', contact });
  await runTurn(session.handler, partyTurn(session.sessionId, contact, OFFER));
  await session.finish({ by: 'engine' });
}

describe('PANT-3537 the deep thinker on every path', () => {
  it.each(Object.keys(PATHS))('%s: on when nothing was chosen, never with quick only', async (name) => {
    const path = PATHS[name] as Path;
    const on = await settingsHome();
    const m = models();
    await talkOnce(on, m.talking, path, on.mechanism.registry);
    expect(m.deep.map((one) => one.model)).toContain('llm.google/gemini-4-helium');

    const off = await settingsHome();
    expect((await off.run(['settings', 'set', 'studio', 'brain.mode', 'quick'], person)).err).toBe('');
    const quick = models();
    await talkOnce(off, quick.talking, path, off.mechanism.registry);
    expect(quick.front.length).toBeGreaterThan(0);
    expect(quick.deep).toEqual([]);
  });

  it('a deep model of another company is opened by its adapter with its own key', async () => {
    const m = models();
    const keys: (string | undefined)[] = [];
    const h = await settingsHome();
    const real = h.mechanism.registry.get('llm.anthropic') as AdapterDescriptor<string>;
    const other: AdapterDescriptor<string> = {
      ...real,
      settingsSchema: z.object({ model: z.string() }) as unknown as AdapterDescriptor<string>['settingsSchema'],
      async create(scope, settings) {
        keys.push((await scope.secrets.get('API_KEY'))?.reveal());
        return m.deepLlm('llm.anthropic', (settings as { model: string }).model) as never;
      },
    };
    const all = h.mechanism.registry;
    const registry: AdapterMechanism['registry'] = {
      ...all,
      byCapability: (capability: never) => all.byCapability(capability),
      get: (id: string) => (id === 'llm.anthropic' ? other : all.get(id)),
    } as never;
    await createLocalSecretBackend({ home: h.home, env: {} }).write(
      secretKey('studio', 'llm.anthropic', 'API_KEY'),
      'invented-key-1',
    );
    const set = await h.run(['settings', 'set', 'studio', 'brain.model', 'llm.anthropic/strong-1'], person);
    expect(set.err).toBe('');
    await talkOnce(h, m.talking, PATHS.phone as Path, registry);
    expect(keys).toEqual(['invented-key-1']);
    expect(m.deep.map((one) => one.model)).toContain('llm.anthropic/strong-1');
  });
});

describe('PANT-3537 settings.thinking', () => {
  it('names both models, what else could think and what 100 calls cost, and never a key', async () => {
    const h = await settingsHome();
    const read = () => readThinking(h.mechanism, h.home, slug('studio'));
    expect(await read()).toMatchObject({ mode: 'default', now: 'quick', front: null, deep: null, choices: [] });

    const adapter = { id: 'llm.google', settings: { model: 'gemini-3.6-flash' } };
    await h.storeBlock('studio', 'adapters', {
      ...((await h.stored('studio')).document as { adapters: object }).adapters,
      llm: adapter,
    });
    const thinking = await read();
    expect(thinking).toMatchObject({
      mode: 'default',
      now: 'layered',
      front: { company: 'Google', model: 'gemini-3.6-flash' },
      deep: { company: 'Google', model: 'gemini-4-helium' },
      problem: null,
    });
    // The models that could do the talking, quickest first, none of them slow (PANT-3629).
    expect(thinking.talks.map((one) => one.model).slice(0, 2)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.6-flash']);
    expect(thinking.talks.every((one) => (one.wait_ms ?? 0) <= 2000)).toBe(true);
    expect(thinking.layered_cost).toBeGreaterThan(thinking.quick_cost as number);
    expect(thinking.choices[0]).toMatchObject({ model: 'gemini-4-helium', usual: true, ready: true });
    expect(thinking.choices.find((one) => one.adapter === 'llm.anthropic')).toMatchObject({ ready: false });

    await h.run(['settings', 'set', 'studio', 'brain.model', 'llm.anthropic/claude-opus-5-5'], person);
    expect(await read()).toMatchObject({ now: 'quick', problem: expect.stringContaining('no key for Anthropic') });
    await createLocalSecretBackend({ home: h.home, env: {} }).write(
      secretKey('studio', 'llm.anthropic', 'API_KEY'),
      'invented-key-1',
    );
    const both = await read();
    expect(both).toMatchObject({ now: 'layered', deep: { company: 'Anthropic' }, problem: null });
    expect(JSON.stringify(both)).not.toContain('invented-key');

    await h.run(['settings', 'set', 'studio', 'talk.model', 'gemini-3.5-flash-lite'], person);
    expect((await read()).front).toMatchObject({ company: 'Google', model: 'gemini-3.5-flash-lite' });
    await h.run(['settings', 'set', 'studio', 'talk.model', 'gemini-3.6-flash'], person);

    const shown = await h.run(['settings', 'thinking', 'studio']);
    expect(shown.err).toBe('');
    expect(shown.out).toContain('gemini-3.6-flash');
  });
});
