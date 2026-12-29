// PANT-3892: a number on Insights and the list it opens. The service counts a figure with the filters of
// `conversations.list` (`FIGURES`); the page opens Conversations with an address. The two must say the same, for every
// figure the service has. The page's own answers and inputs must also be ones the operation takes and gives.
import { describe, expect, it } from 'vitest';
import { FIGURE_NAMES, FIGURES } from '../../../receptionist/src/calls/insights.ts';
import { conversationsListOperation } from '../../../receptionist/src/operations/ops/conversations.ts';
import { insightsShowOperation, NOT_COUNTED } from '../../../receptionist/src/operations/ops/insights.ts';
import { columnOf, NOT_RECORDED, NOT_COUNTED as UNCOUNTED } from '../../src/insights/figures';
import { browserZone, MARKS, TYPES } from '../../src/records/filters';
import { figures, insights } from '../support/insights';

describe('insights.show and the page (PANT-3892)', () => {
  it('every figure of the service has a list on the page, with the same type and mark', () => {
    for (const name of FIGURE_NAMES) {
      const { type, only }: { type?: string; only?: string } = FIGURES[name];
      const { filters } = columnOf(name);
      expect(TYPES.find((one) => one.value === (filters.type ?? 'all'))?.kind ?? undefined, name).toBe(type);
      expect(filters.only, name).toBe(only);
    }
    expect(columnOf('people').filters).toEqual({ view: 'people' });
  });

  it('the list takes every mark the page knows, and the hours', () => {
    const { input } = conversationsListOperation;
    expect(Object.keys(MARKS).sort()).toEqual([...(input.shape.only.unwrap().options as string[])].sort());
    expect(input.safeParse({ only: 'missed' }).success).toBe(false);
    expect(input.safeParse({ from_hour: 8, to_hour: 10, time_zone: browserZone() }).success).toBe(true);
  });

  it('the operation takes what the page sends and gives what the page reads', () => {
    const sent = { slugs: ['ada-desk'], line: 'ln_main', since: '2026-01-01T00:00:00.000Z', time_zone: browserZone() };
    expect(insightsShowOperation.input.safeParse(sent).success).toBe(true);
    const row = { receptionist: 'ada-desk', figures: figures({ score: 71 }), before: null };
    expect(insightsShowOperation.output.safeParse(insights({ receptionists: [row] })).error).toBeUndefined();
    // Whatever the service does not count is in words on the page; a test made by phone is said apart from these.
    const said = [...Object.keys(UNCOUNTED), ...Object.keys(NOT_RECORDED), 'phone_tests'];
    expect(said.sort()).toEqual([...NOT_COUNTED].sort());
  });
});
