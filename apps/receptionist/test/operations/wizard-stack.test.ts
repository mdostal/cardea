// wizard.stack: the pieces by group, the recommended adapter of each marked once with its note, and,
// for a receptionist, what each piece is set to now and the command that changes it.
import { expect, it } from 'vitest';
import { STACK_GROUPS } from '../../src/adapters/stack.js';
import { plainAnswers, request, setupHome } from '../wizard/setup-support.js';

interface StackOutput {
  receptionist: string | null;
  groups: {
    group: string;
    title: string;
    pieces: {
      piece: string;
      recommended: string | null;
      current?: string | null;
      adapters: { adapter: string; recommended: boolean; note: string | null }[];
      change: string;
    }[];
  }[];
}

it('lists the recommended set, and what a receptionist uses now with the command that changes each piece', async () => {
  const h = setupHome();
  expect(await h.services.initInstance(h.home, request(plainAnswers('studio')))).toMatchObject({ ok: true });

  const general = await h.run(['wizard', 'stack', '--json']);
  expect(general.err).toBe('');
  const plain = JSON.parse(general.out) as StackOutput;
  expect(plain.receptionist).toBeNull();
  expect(plain.groups.map((group) => group.group)).toEqual(STACK_GROUPS.map((group) => group.id));
  for (const piece of plain.groups.flatMap((group) => group.pieces)) {
    const marked = piece.adapters.filter((adapter) => adapter.recommended).map((adapter) => adapter.adapter);
    expect(marked).toEqual(piece.recommended === null ? [] : [piece.recommended]);
    expect(piece).not.toHaveProperty('current');
  }

  const one = await h.run(['wizard', 'stack', '--slug', 'studio', '--json']);
  expect(one.err).toBe('');
  const studio = JSON.parse(one.out) as StackOutput;
  expect(studio.receptionist).toBe('studio');
  const pieces = Object.fromEntries(
    studio.groups.flatMap((group) => group.pieces).map((piece) => [piece.piece, piece]),
  );
  expect(pieces.memory).toMatchObject({ current: 'memory.builtin', change: 'cardea settings wizard studio memory' });
  expect(pieces.llm).toMatchObject({ current: null, change: 'cardea settings wizard studio llm' });
  expect(pieces.storage).toMatchObject({
    current: 'storage.local',
    change: 'cardea settings install set storage_adapter <adapter>',
  });
  expect(pieces.llm?.adapters.find((adapter) => adapter.adapter === 'llm.google')?.note).toMatch(/Cost:/);
});

it('refuses a receptionist that does not exist', async () => {
  const h = setupHome();
  expect(await h.services.initInstance(h.home, request(plainAnswers('studio')))).toMatchObject({ ok: true });
  const missing = await h.run(['wizard', 'stack', '--slug', 'nobody']);
  expect(missing.code).not.toBe(0);
  expect(missing.err).toContain('nobody');
});
