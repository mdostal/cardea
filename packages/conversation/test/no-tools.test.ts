// B5.13: the no-tools invariant is a type the engine exports and a section of docs/adapters.md.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { LlmRequest, NoToolsMarker } from '../src/index.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const doc = readFileSync(`${repoRoot}docs/adapters.md`, 'utf8');
const docsCheck = readFileSync(`${repoRoot}scripts/docs-check.mjs`, 'utf8');

describe('B5.13 no-tools invariant', () => {
  it('marker type exported', () => {
    expectTypeOf<NoToolsMarker>().toEqualTypeOf<{ readonly __noTools: true }>();
    const marker: NoToolsMarker = { __noTools: true };
    expect(marker).toEqual({ __noTools: true });
    // @ts-expect-error the marker cannot say that tools are allowed
    const wrong: NoToolsMarker = { __noTools: false };
    expect(wrong).toBeDefined();

    // Every model request must carry it: the field is required.
    expectTypeOf<LlmRequest<unknown>['noTools']>().toEqualTypeOf<NoToolsMarker>();
    expectTypeOf<LlmRequest<unknown>>().toExtend<{ noTools: NoToolsMarker }>();

    // The marker has one definition, in src/trust/no-tools.ts.
    const source = readFileSync(`${repoRoot}packages/conversation/src/trust/no-tools.ts`, 'utf8');
    expect(source).toContain('export type NoToolsMarker = { readonly __noTools: true };');
  });

  it('docs/adapters.md states the no-tools invariant', () => {
    const start = doc.indexOf('\n## No-tools invariant\n');
    expect(start).toBeGreaterThan(-1);
    const next = doc.indexOf('\n## ', start + 4);
    const section = doc.slice(start, next === -1 ? undefined : next);
    expect(section).toContain('`NoToolsMarker`');
    expect(section).toContain('offers the model no tools');
    expect(section).toContain('memory');
    // docs-check holds the same section.
    expect(docsCheck).toContain("section: 'No-tools invariant'");
  });
});
