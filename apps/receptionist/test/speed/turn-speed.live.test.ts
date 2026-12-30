// PANT-4120 with the real model and the real voice: how long a phone turn takes, step by step. It costs a few cents and
// needs a key, so it runs only by hand:
//
//   CARDEA_LIVE_GEMINI_KEY_FILE=<file with the key> [CARDEA_LIVE_MODEL=...] [CARDEA_LIVE_VOICE_MODEL=...] \
//     [CARDEA_LIVE_CALLS=4] [CARDEA_LIVE_FIRST=0] [CARDEA_LIVE_VARIANTS=old,kept,new] [CARDEA_LIVE_PAUSE_MS=0] [CARDEA_LIVE_OUT=<dir>] \
//     npx vitest run apps/receptionist/test/speed/turn-speed.live.test.ts
//
// `old`: every reply whole, connections as Node keeps them. `kept`: the same on connections that stay open. `new`: that,
// and a voice that starts on the first sentence while the rest is still written. They take turns, call by call, so a slow minute at the provider hits all. A turn is two requests.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { keptFetch } from '../../src/adapters/kept-fetch.js';
import { createAiSdkLlm } from '../../src/adapters/llm/ai-sdk.js';
import { createGoogleSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { GOOGLE_SPEECH_MAX_CHARS, TTS_GOOGLE_ID } from '../../src/adapters/tts/google.js';
import { CALLS, type TurnTimes, timedCall, watchModel } from './turn-rig.js';

const KEY_FILE = process.env.CARDEA_LIVE_GEMINI_KEY_FILE;
const MODEL = process.env.CARDEA_LIVE_MODEL ?? 'gemini-3.6-flash';
const VOICE_MODEL = process.env.CARDEA_LIVE_VOICE_MODEL ?? 'gemini-3.8-flash-tts';
const VARIANTS = (process.env.CARDEA_LIVE_VARIANTS ?? 'old,new').split(',');
const STEPS = ['request', 'firstToken', 'firstWords', 'firstSentence', 'modelDone', 'toVoice', 'sound'] as const;

const at = (values: number[], share: number): number | undefined =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))];

describe.skipIf(KEY_FILE === undefined)(`PANT-4120 turn speed on ${MODEL}`, () => {
  it('measures', async () => {
    const apiKey = Secret.of(readFileSync(KEY_FILE as string, 'utf8').trim());
    const all = new Map<string, TurnTimes[]>(VARIANTS.map((name) => [name, []]));
    const calls = Number(process.env.CARDEA_LIVE_CALLS ?? 4);
    const first = Number(process.env.CARDEA_LIVE_FIRST ?? 0);
    for (let i = first; i < first + calls; i += 1) {
      for (const name of i % 2 === 0 ? VARIANTS : VARIANTS.toReversed()) {
        let mark: TurnTimes | undefined;
        let now = () => 0;
        const through: typeof fetch = name === 'old' ? (input, init) => fetch(input, init) : keptFetch;
        const llm = createAiSdkLlm({
          providerId: 'google',
          model: MODEL,
          apiKey,
          fetchImpl: watchModel(
            () => mark,
            () => now(),
            through,
          ),
        });
        const voice = createGoogleSpeech({
          id: TTS_GOOGLE_ID,
          model: VOICE_MODEL,
          voice: 'Vindemiatrix',
          instructions: 'Warm, friendly and unhurried, with a smile in the voice, like a kind person at a front desk.',
          formats: ['wav'],
          maxChars: GOOGLE_SPEECH_MAX_CHARS,
          apiKey,
          fetchImpl: through,
        });
        const turns = await timedCall({
          llm,
          voice,
          lines: CALLS[i % CALLS.length] ?? [],
          begun: (times, clock) => {
            mark = times;
            now = clock;
          },
          ahead: name === 'new',
          pauseMs: Number(process.env.CARDEA_LIVE_PAUSE_MS ?? 0),
        });
        all.get(name)?.push(...turns);
      }
    }
    const lines: string[] = [];
    for (const [name, turns] of all) {
      lines.push(`${name}: ${turns.length} turns, middle / 95 %`);
      for (const step of STEPS) {
        const values = turns.flatMap((turn) => (turn[step] === undefined ? [] : [turn[step]]));
        lines.push(`  ${step.padEnd(14)} ${at(values, 0.5)} / ${at(values, 0.95)}  (${values.length})`);
      }
      const sum = (pick: (turn: TurnTimes) => number | undefined) =>
        Math.round(turns.reduce((all, turn) => all + (pick(turn) ?? 0), 0) / Math.max(1, turns.length));
      lines.push(
        `  tokens a turn: in ${sum((t) => t.inputTokens)}, of them cached ${sum((t) => t.cachedTokens)}, out ${sum((t) => t.outputTokens)}`,
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    if (process.env.CARDEA_LIVE_OUT !== undefined) {
      mkdirSync(process.env.CARDEA_LIVE_OUT, { recursive: true });
      writeFileSync(
        join(process.env.CARDEA_LIVE_OUT, `turns-${Date.now()}.json`),
        JSON.stringify({ model: MODEL, voice: VOICE_MODEL, turns: Object.fromEntries(all) }, null, 1),
      );
    }
    expect([...all.values()].every((turns) => turns.length > 0)).toBe(true);
  }, 110_000);
});
