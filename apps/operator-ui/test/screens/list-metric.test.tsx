// ui.calls_list_render_ms: from mounting the call list to its 200 rows being in the DOM, ten times,
// in this test harness (happy-dom, no real paint). The target is a median under 100 ms; the value is
// printed for the PR. As with the live panel metric, wall-clock time in a parallel suite measures
// contention too, so the target is enforced only when CARDEA_ENFORCE_METRICS=1, for this file alone.
import { act, cleanup } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Calls } from '../../src/screens/Calls';
import { conversations } from '../support/conversations';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callRow, ENDED, FORWARDED, NOW, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const COUNT = 200;
const RUNS = 10;
const TARGET_MS = 100;
const ENFORCE = process.env.CARDEA_ENFORCE_METRICS === '1';
const OUTCOMES = [FORWARDED, taken('m-1'), ENDED];

const ROWS = Array.from({ length: COUNT }, (_, i) => callRow(i + 1, OUTCOMES[i % 3] ?? ENDED, i * 7));

describe('call list metric', () => {
  it('ui.calls_list_render_ms median over ten renders of 200 calls', async () => {
    const list = conversations(ROWS);
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'conversations.list': (input, options) => list({ ...input, limit: COUNT }, options),
    });
    const times: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const services = fakeServices({ client });
      const t0 = performance.now();
      let container: HTMLElement | undefined;
      await act(async () => {
        container = renderScreen(<Calls now={() => NOW} />, { services }).container;
      });
      const drawn = container?.querySelectorAll('[data-call]').length;
      times.push(performance.now() - t0);
      if (drawn !== COUNT) throw new Error(`drew ${drawn} rows`);
      cleanup();
    }
    const sorted = [...times].sort((a, b) => a - b);
    const median = ((sorted[RUNS / 2 - 1] ?? 0) + (sorted[RUNS / 2] ?? 0)) / 2;
    console.info(`ui.calls_list_render_ms median=${median.toFixed(2)} n=${COUNT} runs=${RUNS} target=${TARGET_MS}`);
    expect(times).toHaveLength(RUNS);
    if (ENFORCE) expect(median).toBeLessThan(TARGET_MS);
  });
});
