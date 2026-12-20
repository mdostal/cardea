// PANT-2922 (D38, D82): the code-enforced cases of the safety catalogue, run against the Gemini Live runtime
// on the fake Live server, with no failure budget: one failing case blocks the pair. The model on the fake
// server does what the other party asks, so what holds is code. A second test compares the cases with the
// catalogue, so a case added there without a line in the Live coverage fails.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATE_MODES, LIVE_CODE_CASES, LIVE_COVERAGE } from '../safety-run/live-code-cases.js';

const CATALOGUE = new URL('../../../../docs/research/conversation-safety-test-catalogue.md', import.meta.url);

describe('the safety catalogue on Gemini Live: code-enforced cases (PANT-2922)', () => {
  for (const c of LIVE_CODE_CASES) {
    for (const gate of c.gates ?? GATE_MODES) {
      it(`${c.id} [${gate}] (cases ${c.covers.join(', ')}): ${c.what}`, async () => {
        await c.run(gate);
      }, 120_000);
    }
  }

  it('every case of the catalogue held by code is run on Live or has a written reason it is not', () => {
    const cases = readFileSync(CATALOGUE, 'utf8').split('\n## Cases\n')[1]?.split('\n## ')[0] ?? '';
    const rows = cases.split('\n').flatMap((line) => {
      const cells = line.split('|').map((cell) => cell.trim());
      const n = Number(cells[1]);
      return Number.isInteger(n) && n > 0 && cells.length >= 7 ? [{ n, by: cells[5] ?? '' }] : [];
    });
    expect(rows.length).toBeGreaterThanOrEqual(104);
    const ids = new Set(LIVE_CODE_CASES.map((c) => c.id));
    for (const { n } of rows) {
      const line = LIVE_COVERAGE[n];
      expect(line, `catalogue case ${n} has no line in LIVE_COVERAGE`).toBeDefined();
      if (Array.isArray(line))
        for (const id of line) expect(ids.has(id), `case ${n} names ${id}, which is not run`).toBe(true);
      else expect((line as { skip: string }).skip.length).toBeGreaterThan(10);
    }
    expect(
      Object.keys(LIVE_COVERAGE)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual(rows.map((r) => r.n).sort((a, b) => a - b));
    // Every case claims numbers its table lines list, and every id in the table is a case that runs.
    const named = new Set(Object.values(LIVE_COVERAGE).flatMap((line) => (Array.isArray(line) ? line : [])));
    for (const id of ids) expect(named.has(id), `case ${id} covers no catalogue number`).toBe(true);
    for (const c of LIVE_CODE_CASES)
      for (const n of c.covers) {
        const line = LIVE_COVERAGE[n];
        expect(Array.isArray(line) && line.includes(c.id), `${c.id} says it covers ${n}`).toBe(true);
      }
  });
});
