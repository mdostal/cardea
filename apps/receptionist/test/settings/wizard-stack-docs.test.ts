// The recommended set lives in one place: the docs' table names the same adapter for every piece as
// `STACK_GROUPS`, so the wizard, the docs and a scripted `stack: recommended` run agree.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { STACK_GROUPS } from '../../src/adapters/stack.js';

const DOC = fileURLToPath(new URL('../../../../docs/adapters.md', import.meta.url));

it('the recommended stack table in docs/adapters.md matches the recommended set', () => {
  const text = readFileSync(DOC, 'utf8');
  const section = text.slice(text.indexOf('## Recommended stack'), text.indexOf('## The memory contract'));
  const rows = section
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| Group'))
    .map((line) => line.split('|').map((cell) => cell.trim()));
  const documented = rows.map(([, group, piece, recommended]) => ({
    group,
    piece,
    recommended: recommended === 'none' ? null : (recommended?.match(/^`([^`]+)`/)?.[1] ?? recommended),
  }));
  const shipped = STACK_GROUPS.flatMap((group) =>
    group.pieces.map((piece) => ({ group: group.title, piece: piece.label, recommended: piece.recommended })),
  );
  expect(documented).toEqual(shipped);
});
