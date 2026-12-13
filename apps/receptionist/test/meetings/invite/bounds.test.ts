// J3.15 (j3-invite-parser): bounded input and bounded patterns.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INVITE_CAPS, parseInvite } from '../../../src/meetings/invite/parse.js';

const SRC = join(import.meta.dirname, '../../../src/meetings/invite');
const BUDGET_MS = 2000;

// A regular-expression literal in TypeScript source: `/body/flags` after a
// character that cannot end an expression. Good enough for this directory,
// whose files hold no division.
const LITERAL =
  /(?<=[=(,:[!&|?;{}]\s{0,8}|^\s{0,40}|return\s{1,4})\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+)\/[dgimsuvy]*/gm;

/** True when a group that holds a quantifier is itself quantified, e.g. `(a+)+` or `(?:\d+,)*`. */
export function hasNestedQuantifier(source: string): boolean {
  const stack: boolean[] = [];
  let quantified = false; // whether the current group holds a quantifier
  let i = 0;
  const isQuantifierAt = (at: number) => {
    const ch = source.charAt(at);
    return ch === '*' || ch === '+' || ch === '?' || (ch === '{' && /^\{\d+(,\d*)?\}/.test(source.slice(at)));
  };
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      i += 1;
      while (i < source.length && source.charAt(i) !== ']') i += source.charAt(i) === '\\' ? 2 : 1;
      i += 1;
      continue;
    }
    if (ch === '(') {
      stack.push(quantified);
      quantified = false;
      i += 1;
      if (source.charAt(i) === '?') {
        // group modifier: (?:, (?=, (?!, (?<=, (?<!, (?<name>
        i += 1;
        if (source.charAt(i) === '<' && source.charAt(i + 1) !== '=' && source.charAt(i + 1) !== '!') {
          i = source.indexOf('>', i) + 1;
        } else i += source.charAt(i) === '<' ? 2 : 1;
      }
      continue;
    }
    if (ch === ')') {
      const inner = quantified;
      quantified = stack.pop() ?? false;
      i += 1;
      if (isQuantifierAt(i)) {
        if (inner) return true;
        quantified = true;
      } else if (inner) quantified = true;
      continue;
    }
    if (isQuantifierAt(i)) quantified = true;
    i += 1;
  }
  return false;
}

describe('J3.15 bounds', () => {
  it('bounded input and bounded patterns', () => {
    // The checker itself.
    for (const bad of ['(a+)+', '(?:\\d+,)*', '(a|b*){2,}', '((ab)+c)?', '(?<x>a*)+']) {
      expect(hasNestedQuantifier(bad), bad).toBe(true);
    }
    for (const fine of ['a+b*', '(ab)+', '[(a+)+]', '\\(a+\\)+', '(?:"([^"]{0,9})"|x)', '\\d{1,3}(?:x)']) {
      expect(hasNestedQuantifier(fine), fine).toBe(false);
    }

    // Every pattern in src/meetings/invite.
    const files = readdirSync(SRC).filter((file) => file.endsWith('.ts'));
    expect(files.sort()).toEqual(['dial-in.ts', 'links.ts', 'number-policy.ts', 'parse.ts']);
    let patterns = 0;
    for (const file of files) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const code = text
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
        .join('\n');
      expect(code, `${file}: patterns are literals`).not.toMatch(/new RegExp\(|RegExp\(/);
      for (const match of code.matchAll(LITERAL)) {
        patterns += 1;
        expect(hasNestedQuantifier(match[1] ?? ''), `${file}: /${match[1]}/`).toBe(false);
      }
    }
    expect(patterns).toBeGreaterThanOrEqual(15);

    // Two megabytes built to make careless patterns slow.
    const pieces = [
      `+1 ${'1 '.repeat(40)}x`,
      '<'.repeat(200),
      `<a href="${'h'.repeat(300)}`,
      `https://zoom.us/j/${'1'.repeat(500)}`,
      `Meeting ID: ${'1 '.repeat(100)}`,
      `tel:+1${',;'.repeat(100)}`,
      `&#${'1'.repeat(50)}`,
      '<script>'.repeat(5),
    ];
    let description = '';
    for (let n = 0; description.length < 2 * 1024 * 1024; n += 1) description += pieces[n % pieces.length];
    expect(description.length).toBeGreaterThanOrEqual(2 * 1024 * 1024);
    for (const input of [
      { description },
      { description: description.replace(/</g, '') },
      {
        location: description,
        conference: Array.from({ length: 1000 }, () => ({ kind: 'phone' as const, value: description })),
      },
    ]) {
      const started = performance.now();
      const result = parseInvite(input, { allowedCountries: ['US'] });
      expect(performance.now() - started).toBeLessThan(BUDGET_MS);
      expect(result.link).toBeUndefined();
    }

    // The cut is at the documented cap: a link that starts past it is not seen.
    const link = 'https://zoom.us/j/81234567890';
    const pad = (n: number) => 'x'.repeat(n);
    const cap = INVITE_CAPS.description;
    expect(parseInvite({ description: `${pad(cap - link.length - 1)} ${link}` }, { allowedCountries: [] }).link).toBe(
      link,
    );
    expect(parseInvite({ description: `${pad(cap)} ${link}` }, { allowedCountries: [] }).link).toBeUndefined();
    expect(cap).toBe(100_000);
  });
});
