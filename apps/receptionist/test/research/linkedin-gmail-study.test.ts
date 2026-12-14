// D4.30: the LinkedIn and Gmail study backs every claim about a provider with an address and a date,
// gives each way in its cost and its risk to the account, and recommends one way per channel.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const report = readFileSync(new URL('../../../../docs/research/linkedin-gmail-channels.md', import.meta.url), 'utf8');

/** The text of one `##` section. */
function section(title: string): string {
  const [, rest] = report.split(`\n## ${title}\n`);
  if (rest === undefined) throw new Error(`the report has no section "${title}"`);
  return rest.split('\n## ')[0] as string;
}

/** The rows of the first table in `text`, without its head. */
function rows(text: string): string[][] {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => line.startsWith('|'));
  const table: string[] = [];
  for (const line of lines.slice(first)) {
    if (!line.startsWith('|')) break;
    table.push(line);
  }
  return table.slice(2).map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
}

describe('the LinkedIn and Gmail study', () => {
  const sources = rows(section('Sources'));

  it('every source has an address and the date it was read', () => {
    expect(sources.map(([id]) => Number(id))).toEqual(sources.map((_, i) => i + 1));
    for (const [id, page, read, dated] of sources) {
      expect(page, `source ${id}`).toMatch(/^\[.+\]\(https:\/\/[^)\s]+\)$/);
      expect(read, `source ${id}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(dated, `source ${id}`).toBeTruthy();
    }
  });

  it('every reference has a source and every source is used', () => {
    const body = report.split('\n## Sources\n')[0] as string;
    const used = new Set([...body.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1])));
    expect([...used].sort((a, b) => a - b)).toEqual(sources.map(([id]) => Number(id)));
  });

  it('every way in has its cost and its risk to the account', () => {
    for (const [channel, atLeast] of [
      ['Gmail', 3],
      ['LinkedIn', 5],
    ] as const) {
      const ways = rows(section(channel).split('\n### Ways in\n')[1] as string);
      expect(ways.length).toBeGreaterThanOrEqual(atLeast);
      for (const way of ways) {
        expect(way).toHaveLength(4);
        for (const cell of way) expect(cell, way[0]).toBeTruthy();
      }
    }
  });

  it('one recommendation per channel', () => {
    for (const channel of ['Gmail', 'LinkedIn']) {
      expect(section(channel).split(`\n### Recommendation for ${channel}\n`)).toHaveLength(2);
    }
    for (const title of ['Open questions', 'Stories', "Staying out of another tool's conversations"]) {
      expect(section(title).trim().length, title).toBeGreaterThan(100);
    }
  });
});
