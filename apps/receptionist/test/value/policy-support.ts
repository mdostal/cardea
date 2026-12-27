// Shared set-up for the value policy tests (s21-value-policy, PANT-3403). Invented slugs and items only.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import type { ValueRating } from '../../src/value/types.js';
import { settingsHome } from '../settings/helpers.js';

export type RatingIn = Pick<ValueRating, 'item' | 'version' | 'score' | 'thin' | 'hold' | 'kind'>;

let n = 0;
/** A rated booking (or thread) with only what the policy reads. */
export function rated(score: number, extra: Partial<RatingIn> = {}): RatingIn {
  n += 1;
  return {
    item: { kind: 'booking', channel: '', id: `bk-${n}` },
    version: 1,
    score,
    thin: false,
    hold: null,
    kind: 'buy',
    ...extra,
  };
}

/** 10:00 UTC on a Wednesday, plus whole days. */
export const WED = Date.UTC(2027, 0, 6, 10, 0, 0);
export const DAY = 86_400_000;

/** A home with outside receptionists `studio` (made by settingsHome) and `front`, and the terminal approver. */
export async function policyHome() {
  const h = await settingsHome();
  await h.add('front');
  const services = { ...h.service } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });

  const ok = async (argv: string[]) => {
    const res = await h.run(argv, { confirm: async () => true });
    expect(res.err, argv.join(' ')).toBe('');
    return res.out;
  };

  /** Proposes a whole policy at the terminal and returns the approval id. */
  async function propose(baseRevision: number, policy: unknown, verb: 'propose' | 'apply' = 'propose') {
    const file = join(h.home, `policy-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify(policy));
    const res = await h.run([
      'value',
      'policy',
      verb,
      '--base-revision',
      String(baseRevision),
      '--file',
      file,
      '--json',
    ]);
    return res;
  }

  /** The person at the terminal types back the code shown. */
  const approve = (id: string) =>
    h.run(['approve', id], {
      isTerminal: true,
      ask: async (question: string) => /Type "([A-Z0-9]{6})"/.exec(question)?.[1]?.toLowerCase() ?? '',
    });

  const registry = async <T>(sql: string): Promise<T[]> => {
    const store = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    try {
      return await store.all<T>(sql);
    } finally {
      await store.close();
    }
  };

  return { h, approvals, services, ok, propose, approve, registry };
}
