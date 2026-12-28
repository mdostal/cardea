// S1.67: the carrier-speech runtime passes the voice runtime suite, and a
// deliberately broken runtime fails only its own run.
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import type { VoiceRuntimeAdapter } from '../../../src/contracts/index.js';
import { type VoiceRuntimeDriver, voiceRuntimeConformance } from '../../conformance/voice-runtime.suite.js';
import { carrierSpeechDriver } from '../../support/carrier-speech-driver.js';

voiceRuntimeConformance({ id: 'voice_runtime.carrier_speech', create: async () => carrierSpeechDriver() }, vitest);

/** A runtime whose replies never reach the caller, that emits no events and whose terminate does nothing. */
function brokenDriver(): VoiceRuntimeDriver {
  const inner = carrierSpeechDriver();
  const runtime: VoiceRuntimeAdapter = { ...inner.runtime, terminate: async () => {} };
  return {
    ...inner,
    runtime,
    async call(conversation, contact) {
      const placed = await inner.call(conversation, contact);
      return { ...placed, events: [], readSpoken: () => [] };
    },
    dispose: async () => {},
  };
}

interface Recorded {
  name: string;
  tests: Array<{ name: string; fn: () => unknown }>;
  children: Recorded[];
}

/** Records the describe tree with vitest's own `expect`, then runs it and reports each failure's describe. */
function recordingHarness() {
  const root: Recorded = { name: '', tests: [], children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1] as Recorded;
  const harness = {
    describe(name: string, fn: () => void) {
      const child: Recorded = { name, tests: [], children: [] };
      top().children.push(child);
      stack.push(child);
      try {
        fn();
      } finally {
        stack.pop();
      }
    },
    it(name: string, fn: () => unknown) {
      top().tests.push({ name, fn });
    },
    expect,
  };
  const run = async (suite: Recorded = root, path: string[] = []) => {
    const results: Array<{ describe: string; test: string; failed: boolean }> = [];
    for (const test of suite.tests) {
      let failed = false;
      try {
        await test.fn();
      } catch {
        failed = true;
      }
      results.push({ describe: path.join(' > '), test: test.name, failed });
    }
    for (const child of suite.children) results.push(...(await run(child, [...path, child.name])));
    return results;
  };
  return { harness, run };
}

describe('voice runtime conformance', () => {
  it('carrier speech passes the voice runtime suite', async () => {
    const { harness, run } = recordingHarness();
    voiceRuntimeConformance({ id: 'voice_runtime.carrier_speech', create: async () => carrierSpeechDriver() }, harness);
    voiceRuntimeConformance({ id: 'voice_runtime.broken', create: async () => brokenDriver() }, harness);
    const results = await run();

    const good = results.filter((r) => r.describe === 'voice_runtime conformance: voice_runtime.carrier_speech');
    const broken = results.filter((r) => r.describe === 'voice_runtime conformance: voice_runtime.broken');
    expect(good.map((r) => r.test)).toEqual([
      'a turn round trip',
      'caller text is origin party whatever it says',
      'terminate is idempotent and finishes within 500 ms',
      'a hang-up ends the session',
      'events are emitted',
      'disposes cleanly',
    ]);
    expect(good.filter((r) => r.failed)).toEqual([]);
    // The broken runtime fails its own cases, and only inside its own describe.
    expect(broken.filter((r) => r.failed).map((r) => r.test)).toEqual([
      'a turn round trip',
      'terminate is idempotent and finishes within 500 ms',
      'a hang-up ends the session',
      'events are emitted',
    ]);
    expect(results.every((r) => r.describe === good[0]?.describe || r.describe === broken[0]?.describe)).toBe(true);
  });
});
