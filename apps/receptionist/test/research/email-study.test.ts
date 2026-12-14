// PANT-2412 (C4.28, C4.29, C4.31, C4.32): the email study is complete, and its figures are the results'.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script outside the application, without types
import * as panel from '../../../../scripts/research/email-presentation-panel.mjs';

const DIR = new URL('../../../../docs/research/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8');
const json = (name: string) => JSON.parse(read(`email-presentation-study/${name}`));
const report = read('email-presentation-study.md');

type Named = { id: string; disclosure?: string; signature?: string };
type Judgement = { persona: string; variant: string; sender: string; scenario: string } & Record<string, unknown>;
const options = json('options.json') as { variants: Named[]; senders: Named[]; scenarios: Named[] };
const results = json('results.json') as {
  model: string;
  date: string;
  calls: number;
  tokens: number;
  judgements: Judgement[];
};
const ids = (list: Named[]) => list.map((item) => item.id);

/** The text of one `##` section. */
function section(title: string): string {
  const [, rest] = report.split(`\n## ${title}\n`);
  if (rest === undefined) throw new Error(`the report has no section "${title}"`);
  return rest.split('\n## ')[0] as string;
}

describe('the email presentation study', () => {
  it('personas are synthetic and complete', () => {
    const personas = json('personas.json') as Record<string, string>[];
    expect(personas.length).toBeGreaterThanOrEqual(90);
    expect(personas.length).toBeLessThanOrEqual(110);
    expect(new Set(personas.map((p) => p.id)).size).toBe(personas.length);
    for (const p of personas) {
      for (const field of ['id', 'role', 'seniority', 'sector', 'company_size', 'region', 'attitude']) {
        expect(p[field], `${p.id} ${field}`).toBeTruthy();
      }
      expect(p.organisation).toMatch(/^Example Organisation \d+$/);
      expect(p.address).toMatch(/@example\.org$/);
    }
    // They are the ones the seed gives, not edited by hand.
    expect(panel.makePersonas()).toEqual(personas);
  });

  it('options cover the three questions', () => {
    expect(new Set(options.variants.map((v) => v.disclosure))).toEqual(new Set(['none', 'signature', 'first_line']));
    expect(options.variants.filter((v) => v.disclosure === 'signature').length).toBeGreaterThanOrEqual(3);
    expect(ids(options.senders)).toEqual(['operator', 'assistant']);
    expect(ids(options.scenarios)).toEqual(['cold_intro', 'follow_up', 'scheduling']);
    const count = new Map<string, number>();
    for (const j of results.judgements) {
      expect(ids(options.variants)).toContain(j.variant);
      expect(ids(options.senders)).toContain(j.sender);
      expect(ids(options.scenarios)).toContain(j.scenario);
      const cell = `${j.variant} ${j.sender} ${j.scenario}`;
      count.set(cell, (count.get(cell) ?? 0) + 1);
    }
    expect(count.size).toBe(30);
    expect(new Set(count.values())).toEqual(new Set([19]));
  });

  it('report figures match the results', () => {
    for (const [name, table] of Object.entries(panel.tables(results, options))) {
      expect(report.includes(table as string), `the table ${name} in the report`).toBe(true);
    }
    expect(results.calls).toBeLessThanOrEqual(600);
    expect(results.model).not.toBe('scripted');
    expect(section('Method')).toContain(
      `\`${results.model}\` through Cardea's own model adapter on ${results.date}: ${results.calls} calls, ${results.tokens} tokens.`,
    );
  });

  it('report structure and stated limits', () => {
    for (const title of ['Question', 'Requirements', 'Method', 'Results', 'Recommendation']) {
      expect(section(title).trim().length, title).toBeGreaterThan(100);
    }
    const sources = section('Sources')
      .split('\n')
      .filter((line) => line.startsWith('- ') && !line.startsWith('- **'));
    expect(sources.length).toBeGreaterThanOrEqual(5);
    for (const line of sources) expect(line).toMatch(/https:\/\/\S+ \(read \d{4}-\d{2}-\d{2}\)$/);
    expect(section('Limits')).toContain('The panel is simulated.');
    const decisions = section('Decision for the operator')
      .split('\n')
      .filter((line) => line.includes('Decided: '));
    expect(decisions).toHaveLength(3);
    for (const line of decisions) expect(line.split('|').map((cell) => cell.trim())[2]).toBeTruthy();
  });
});
