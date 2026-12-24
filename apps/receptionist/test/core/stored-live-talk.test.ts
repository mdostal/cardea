// PANT-3420: the Talk page's voice on Gemini Live with the Google key the receptionist already has. The
// choice reads the receptionist's own Live runtime key, or its Google model's key; the leg runs one
// conversation on the local channel for the operator only, nothing recorded, with the browser's 16 kHz
// PCM going to Live and Live's answer coming back at 16 kHz. The fake Live server stands in; nothing
// calls Google, and every key is invented.
import { Secret, type TtsAdapter } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { LLM_KEY_SECRET } from '../../src/adapters/llm/descriptor-common.js';
import { googleLlm } from '../../src/adapters/llm/google.js';
import { GeminiLiveSettingsSchema } from '../../src/adapters/voice-runtime/gemini-live/descriptor.js';
import { GEMINI_LIVE_RUNTIME_ID } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { storedSettings } from '../../src/cli/services.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { type LiveTalkSeams, liveTalkChoice, liveTalkLeg } from '../../src/core/stored-live-talk.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { createFakeLive, createVoiceBook, FAKE_MS_PER_CHAR } from '../support/fake-live.js';
import { settle } from '../support/fake-relay.js';
import { STEP_MS } from '../support/gemini-live-rig.js';
import { fakeClock } from '../support/scripted-conversation.js';

const LIVE_KEY = 'fake-live-key-not-real';
const MODEL_KEY = 'fake-model-key-not-real';

/** A home runtime and registry that answer only what the choice asks. */
function chooser(opts: {
  state?: string;
  voice?: { adapterId: string; settings?: unknown };
  llm?: string;
  keys?: Record<string, string>;
}) {
  const runtime = {
    access: {
      receptionist: async () => (opts.state === undefined ? undefined : { state: opts.state }),
      secretsFor: (_slug: string, adapter: { id: string }) => ({
        get: async (name: string) => {
          const value = name === LLM_KEY_SECRET ? opts.keys?.[adapter.id] : undefined;
          return value === undefined ? undefined : Secret.of(value);
        },
      }),
    },
    choose: async (_slug: string, capability: string) =>
      capability === 'voice_runtime' ? opts.voice : opts.llm ? { adapterId: opts.llm } : undefined,
  };
  const registry = { get: (id: string) => (id === GEMINI_LIVE_RUNTIME_ID ? { id } : undefined) };
  return { slug: slug('studio'), runtime, registry } as unknown as Parameters<typeof liveTalkChoice>[0];
}

describe('PANT-3420 the Talk page voice on Gemini Live', () => {
  it('uses the Live runtime key, else the Google model key, and nothing else', async () => {
    const live = await liveTalkChoice(
      chooser({
        state: 'ready',
        voice: { adapterId: GEMINI_LIVE_RUNTIME_ID, settings: { voice: 'Kore' } },
        llm: googleLlm.id,
        keys: { [GEMINI_LIVE_RUNTIME_ID]: LIVE_KEY, [googleLlm.id]: MODEL_KEY },
      }),
    );
    expect(live?.apiKey.reveal()).toBe(LIVE_KEY);
    expect(live?.settings.voice).toBe('Kore');

    // The Google model's key, with the default Live settings, when Live is not the runtime.
    const model = await liveTalkChoice(
      chooser({ state: 'ready', llm: googleLlm.id, keys: { [googleLlm.id]: MODEL_KEY } }),
    );
    expect(model?.apiKey.reveal()).toBe(MODEL_KEY);
    expect(model?.settings).toEqual(GeminiLiveSettingsSchema.parse({}));

    // A Live runtime with no key of its own falls back to the Google model's.
    const fallback = await liveTalkChoice(
      chooser({
        state: 'ready',
        voice: { adapterId: GEMINI_LIVE_RUNTIME_ID },
        llm: googleLlm.id,
        keys: { [googleLlm.id]: MODEL_KEY },
      }),
    );
    expect(fallback?.apiKey.reveal()).toBe(MODEL_KEY);

    // Not ready, another model, or the Google model with no key: no Live voice.
    expect(
      await liveTalkChoice(chooser({ state: 'draft', llm: googleLlm.id, keys: { [googleLlm.id]: MODEL_KEY } })),
    ).toBeUndefined();
    expect(
      await liveTalkChoice(chooser({ state: 'ready', llm: 'llm.openai', keys: { 'llm.openai': MODEL_KEY } })),
    ).toBeUndefined();
    expect(await liveTalkChoice(chooser({ state: 'ready', llm: googleLlm.id }))).toBeUndefined();
  });

  it('talks by voice through the fake Live socket: audio both ways at 16 kHz, seen live, ended by the page', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    const recording = await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], {
      confirm: async () => true,
    });
    expect(recording.err).toBe('');
    const runtime = h.mechanism.open(h.home);
    onCleanup(() => runtime.close());
    const wall = { now: () => Date.now() };
    const bus = createEventBus({ clock: wall });
    const live = createLiveSide({ bus, journal: createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: wall }) });
    onCleanup(() => live.close());
    const events: ConversationEvent[] = [];
    bus.subscribeAll((event) => events.push(event));

    const time = fakeClock();
    const book = createVoiceBook();
    const fake = createFakeLive(book, time.timers);
    const lines: string[] = [];
    const tts: TtsAdapter = {
      id: 'tts.fake',
      formats: ['wav'],
      maxChars: 1000,
      async speak({ text }: { text: string }) {
        lines.push(text);
        return { audio: book.wav(text), format: 'wav' };
      },
    } as unknown as TtsAdapter;
    const seams: LiveTalkSeams = {
      connect: fake.connect,
      wire: (apiKey, model) => createLiveWire({ apiKey, model, baseURL: 'http://fake-live.invalid/v1beta' }),
      lines: () => tts,
      timers: time.timers,
      clock: time.clock,
    };
    const warnings: string[] = [];
    const leg = liveTalkLeg(
      {
        home: h.home,
        slug: slug('studio'),
        runtime,
        registry: h.mechanism.registry,
        settings: storedSettings,
        live,
        llm: scriptedLlm([]),
        warn: (error, message) => void warnings.push(`${message}: ${String(error)}`),
      },
      { apiKey: Secret.of(LIVE_KEY), settings: GeminiLiveSettingsSchema.parse({}) },
      seams,
    );
    const advance = async (ms: number) => {
      await settle();
      for (let gone = 0; gone < ms; gone += STEP_MS) {
        time.elapse(Math.min(STEP_MS, ms - gone));
        await settle();
      }
    };

    const heard: Int16Array[] = [];
    const page = new AbortController();
    let disconnected = 0;
    const publish = await leg.join(
      (pcm) => void heard.push(pcm),
      page.signal,
      () => void disconnected++,
    );
    const sessionId = await leg.session;
    await expect.poll(() => fake.sessions.length).toBe(1);
    await advance(STEP_MS);
    const socket = fake.latest();
    // The receptionist's Google key reaches Live, and only Live.
    expect(JSON.stringify([socket.url, socket.headers])).toContain(LIVE_KEY);

    // The opening line plays out first, then the operator speaks: 16 kHz PCM goes to Live.
    await advance(10_000);
    const before = socket.audioFrames();
    for (let i = 0; i < 10; i++) await publish(new Int16Array(320).fill(1500));
    await advance(STEP_MS * 2);
    expect(socket.audioFrames()).toBeGreaterThan(before);

    // Live answers at 24 kHz; the page gets it at 16 kHz.
    const reply = 'Thanks, I will pass that on.';
    const already = heard.reduce((n, pcm) => n + pcm.length, 0);
    socket.hear('Please tell them I called.');
    await advance(STEP_MS);
    void socket.reply(reply);
    await advance(reply.length * FAKE_MS_PER_CHAR + 3000);
    const samples = heard.reduce((n, pcm) => n + pcm.length, 0) - already;
    const expected = (16000 * reply.length * FAKE_MS_PER_CHAR) / 1000;
    expect(samples).toBeGreaterThan(expected * 0.9);
    expect(samples).toBeLessThan(expected * 1.1);

    // The page ends it: the conversation ends as a hang-up and shows in Live like any other.
    page.abort();
    await advance(STEP_MS * 5);
    await leg.ended;
    expect(socket.closed).toBe(true);
    const mine = events.filter((event) => event.sessionId === sessionId).map((event) => event.type);
    expect(mine).toContain('session.started');
    expect(mine).toContain('session.ended');
    expect(mine).toContain('turn.heard');
    const started = events.find((event) => event.sessionId === sessionId && event.type === 'session.started');
    expect(started?.data).toMatchObject({ runtimeId: GEMINI_LIVE_RUNTIME_ID, recording: 'transcript_only' });
    const ended = events.find((event) => event.sessionId === sessionId && event.type === 'session.ended');
    expect(ended?.data).toMatchObject({ endedBy: 'caller_hung_up' });
    // The call is kept like any other, for Calls.
    const calls = await h.run(['calls', 'list', 'studio', '--json']);
    expect(calls.code, calls.err).toBe(0);
    expect(JSON.parse(calls.out).calls).toEqual([
      expect.objectContaining({
        channel_id: 'channel.local',
        runtime_id: GEMINI_LIVE_RUNTIME_ID,
        path: 'browser_voice',
        recording_mode: 'transcript_only',
        outcome: { kind: 'ended', why: 'caller_hung_up' },
      }),
    ]);
    // The opening line was said in the line voice.
    expect(lines).toHaveLength(1);
    expect(disconnected).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('a leg given up before it joins neither opens the receptionist nor calls Live', async () => {
    const h = await settingsHome();
    const runtime = h.mechanism.open(h.home);
    onCleanup(() => runtime.close());
    const time = fakeClock();
    const fake = createFakeLive(createVoiceBook(), time.timers);
    const deps = {
      home: h.home,
      slug: slug('studio'),
      runtime,
      registry: h.mechanism.registry,
      settings: storedSettings,
    };
    const choice = { apiKey: Secret.of(LIVE_KEY), settings: GeminiLiveSettingsSchema.parse({}) };

    const cancelled = liveTalkLeg(deps, choice, { connect: fake.connect });
    cancelled.cancel();
    await cancelled.ended;

    const aborted = liveTalkLeg(deps, choice, { connect: fake.connect });
    await expect(
      aborted.join(
        () => {},
        AbortSignal.abort(),
        () => {},
      ),
    ).rejects.toThrow(/given up/);
    await aborted.ended;
    expect(fake.sessions).toHaveLength(0);
  });
});
