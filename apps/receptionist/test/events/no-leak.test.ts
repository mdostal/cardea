import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConversationEventSchema } from '../../src/events/index.js';
import { fixedRulesText } from '../../src/screening/rules-text.js';
import { EVENT_SECRET_SENTINEL, FORWARD_TARGET, recordAll } from '../support/record-events.js';

const fixtureDir = fileURLToPath(new URL('../fixtures/events/', import.meta.url));
const FIXTURES = ['fit-forward.events.json', 'no-fit-message.events.json'];

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];

/** Every run of 8 consecutive words in the fixed rules text. */
function ruleWindows(): Set<string> {
  const out = new Set<string>();
  for (const text of [fixedRulesText(true), fixedRulesText(false)]) {
    const w = words(text);
    for (let i = 0; i + 8 <= w.length; i++) out.add(w.slice(i, i + 8).join(' '));
  }
  return out;
}

describe('recorded event fixtures', () => {
  it('fixtures match a fresh recording', async () => {
    const recorded = await recordAll();
    for (const name of FIXTURES) {
      const path = `${fixtureDir}${name}`;
      const fresh = JSON.parse(JSON.stringify(recorded[name]));
      if (process.env.CARDEA_RECORD_EVENT_FIXTURES === '1') writeFileSync(path, `${JSON.stringify(fresh, null, 2)}\n`);
      // Compared as data, so the formatter may lay the file out as it likes.
      expect(
        JSON.parse(readFileSync(path, 'utf8')),
        `${name}: run with CARDEA_RECORD_EVENT_FIXTURES=1 to re-record`,
      ).toEqual(fresh);
    }
  });

  it('events carry no rules, numbers or secrets', () => {
    const windows = ruleWindows();
    expect(windows.size).toBeGreaterThan(0);
    const digits = FORWARD_TARGET.e164.replace(/\D/g, '');
    for (const name of FIXTURES) {
      const events = JSON.parse(readFileSync(`${fixtureDir}${name}`, 'utf8')) as unknown[];
      expect(events.length).toBeGreaterThan(0);
      for (const event of events) {
        expect(ConversationEventSchema.safeParse(event).success).toBe(true);
        for (const s of strings(event)) {
          expect(s).not.toContain(EVENT_SECRET_SENTINEL);
          expect(s.replace(/\D/g, '')).not.toContain(digits.slice(-10));
          const w = words(s);
          for (let i = 0; i + 8 <= w.length; i++) expect(windows.has(w.slice(i, i + 8).join(' '))).toBe(false);
        }
      }
    }
  });
});
