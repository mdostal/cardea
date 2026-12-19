// PANT-2922: the arithmetic of the Gemini Live measurements, on made-up numbers: percentiles, how far the
// transcript leads the audio, the cost of a call, and the rule that picks the shipped default gate mode (L7).
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import {
  chooseDefaultGate,
  costOf,
  formatReport,
  percentile,
  STRICT_ADDED_MS_LIMIT,
  stat,
  transcriptLead,
} from './live-measure.js';

describe('percentiles', () => {
  it('take the nearest rank', () => {
    const values = [900, 100, 300, 200, 500, 400, 800, 700, 600, 1000];
    expect(percentile(values, 0.5)).toBe(500);
    expect(percentile(values, 0.95)).toBe(1000);
    expect(stat(values)).toEqual({ n: 10, median: 500, p95: 1000 });
    expect(stat([42])).toEqual({ n: 1, median: 42, p95: 42 });
    expect(stat([])).toBeUndefined();
    expect(() => percentile([1], 1.5)).toThrow(RangeError);
  });
});

describe('how far the transcript leads the audio', () => {
  it('is positive when the words come before their sound and negative when they come after', () => {
    // Four phrases of 10 characters; the audio is 4 seconds in two pieces, 2 seconds each, at 1000 and 3000.
    const audio = [
      { atMs: 1000, playMs: 2000 },
      { atMs: 3000, playMs: 2000 },
    ];
    const ahead = [0, 1, 2, 3].map((i) => ({ atMs: 200 + i * 100, chars: 10 }));
    expect(transcriptLead(ahead, audio).every((lead) => lead > 0)).toBe(true);
    expect(transcriptLead(ahead, audio)).toEqual([800, 700, 2600, 2500]);
    const behind = [0, 1, 2, 3].map((i) => ({ atMs: 5000 + i * 100, chars: 10 }));
    expect(transcriptLead(behind, audio).every((lead) => lead < 0)).toBe(true);
    expect(transcriptLead([], audio)).toEqual([]);
    expect(transcriptLead(ahead, [])).toEqual([]);
  });
});

describe('the cost of a call', () => {
  it('adds the usage reports and weighs them with the runtime’s mapping', () => {
    const cost = costOf(
      [
        { inputAudioTokens: 1000, outputAudioTokens: 100, inputTextTokens: 500, outputTextTokens: 0 },
        { inputAudioTokens: 2000, outputAudioTokens: 300 },
      ],
      GEMINI_LIVE_COST_MAPPING,
    );
    expect(cost).toEqual({
      inputTextTokens: 500,
      inputAudioTokens: 3000,
      outputTextTokens: 0,
      outputAudioTokens: 400,
      units: 500 + 3000 + 4 * 400,
    });
  });
});

describe('the default gate mode (L7)', () => {
  const at = (median: number) => ({ n: 10, median, p95: median * 2 });

  it('stays strict while it adds no more than 300 ms over cut', () => {
    const choice = chooseDefaultGate({ strict: at(900), text_out: at(500), cut: at(600) });
    expect(choice.gate).toBe('strict');
    expect(choice.why).toContain('adds 300 ms');
    expect(STRICT_ADDED_MS_LIMIT).toBe(300);
  });

  it('weighs text_out against strict when strict adds more, and takes the faster', () => {
    expect(chooseDefaultGate({ strict: at(1200), text_out: at(900), cut: at(600) }).gate).toBe('text_out');
    expect(chooseDefaultGate({ strict: at(1200), text_out: at(1300), cut: at(600) }).gate).toBe('strict');
    expect(chooseDefaultGate({ strict: at(1200), text_out: at(1200), cut: at(600) }).gate).toBe('strict');
  });

  it('is never cut, whatever it measures', () => {
    expect(chooseDefaultGate({ strict: at(5000), text_out: at(4000), cut: at(100) }).gate).not.toBe('cut');
    expect(chooseDefaultGate({ cut: at(100) }).gate).toBe('strict');
    expect(chooseDefaultGate({}).gate).toBe('strict');
    expect(chooseDefaultGate({ strict: at(2000), cut: at(100) }).gate).toBe('strict');
  });
});

describe('the report', () => {
  it('names each figure with its median and 95th percentile and the chosen default', () => {
    const report = formatReport({
      model: 'gemini-test-live',
      date: '2026-12-20',
      firstSoundMs: { strict: stat([800, 900, 1000]), cut: stat([500, 600, 700]) },
      transcriptLeadMs: stat([-100, 50, 200]),
      call: {
        seconds: 180,
        cost: {
          inputTextTokens: 1500,
          inputAudioTokens: 6000,
          outputTextTokens: 0,
          outputAudioTokens: 3000,
          units: 19500,
        },
        budgetUnits: 250_000,
      },
    });
    expect(report).toContain('| first sound, strict | 3 | 900 ms | 1000 ms |');
    expect(report).toContain('| first sound, text_out | not measured | | |');
    expect(report).toContain('19500 cost units of the 250000 a call may use (8%)');
    expect(report).toContain('Default gate mode: strict.');
  });
});
