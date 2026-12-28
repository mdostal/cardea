// S1.108: the LiveKit runtime passes the voice runtime suite through a driver
// over the bridge (a fake worker on the voice link; no LiveKit server).
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { voiceRuntimeConformance } from '../../conformance/voice-runtime.suite.js';
import { liveKitDriver } from '../../support/livekit-driver.js';

voiceRuntimeConformance({ id: 'voice_runtime.livekit', create: async () => liveKitDriver() }, vitest);

describe('livekit conformance', () => {
  it('livekit passes the voice runtime suite', async () => {
    const tests: Array<{ name: string; fn: () => unknown }> = [];
    const harness = {
      describe: (_name: string, fn: () => void) => fn(),
      it: (name: string, fn: () => unknown) => {
        tests.push({ name, fn });
      },
      expect,
    };
    voiceRuntimeConformance({ id: 'voice_runtime.livekit', create: async () => liveKitDriver() }, harness);
    const failed: string[] = [];
    for (const test of tests) {
      try {
        await test.fn();
      } catch {
        failed.push(test.name);
      }
    }
    expect(tests.map((t) => t.name)).toContain('terminate is idempotent and finishes within 500 ms');
    expect(failed).toEqual([]);
  });
});
describe('LiveKit on Plivo', () =>
  voiceRuntimeConformance({ id: 'voice_runtime.livekit', create: async () => liveKitDriver({}, true) }, vitest));
