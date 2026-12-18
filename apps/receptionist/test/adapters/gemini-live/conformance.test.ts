// PANT-2921, AC8: the Gemini Live runtime passes the voice runtime conformance suite on the fake Live
// server and a fake Plivo stream, the 500 ms kill path included.
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { voiceRuntimeConformance } from '../../conformance/voice-runtime.suite.js';
import { geminiLiveDriver } from '../../support/gemini-live-driver.js';

voiceRuntimeConformance({ id: 'voice_runtime.gemini_live', create: async () => geminiLiveDriver() }, vitest);

describe('gemini live conformance', () => {
  it('gemini live passes the voice runtime suite', async () => {
    const tests: Array<{ name: string; fn: () => unknown }> = [];
    const harness = {
      describe: (_name: string, fn: () => void) => fn(),
      it: (name: string, fn: () => unknown) => {
        tests.push({ name, fn });
      },
      expect,
    };
    voiceRuntimeConformance({ id: 'voice_runtime.gemini_live', create: async () => geminiLiveDriver() }, harness);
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
