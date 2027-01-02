// s24-rehearsal, S24.62 (PANT-3513): what the call screen needs a real call to prove is in the ledger as not run.
// The scripted meeting (test/e2e/screen-rehearsal.test.ts) is the stand-in for each; it never moves a check.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const SCREEN_CHECKS = [
  'live-screen-meet',
  'live-screen-stop',
  'live-screen-phone',
  'live-screen-lookup',
  'live-screen-cost',
] as const;

interface Check {
  id: string;
  status: string;
  where: string;
  date: unknown;
  evidence: unknown;
}

const planned = parse(readFileSync(new URL('../../../../.pHive/live-check-tickets.yaml', import.meta.url), 'utf8')) as {
  tickets: Record<string, string[]>;
};
const ledger = parse(readFileSync(new URL('../../../../docs/live-checks.yaml', import.meta.url), 'utf8')) as {
  checks: Check[];
};

describe('S24.62 docs/live-checks.yaml', () => {
  it.each(SCREEN_CHECKS)('holds %s as not run, with stand-in evidence only', (id) => {
    const found = ledger.checks.filter((c) => c.id === id);
    expect(found).toHaveLength(1);
    const check = found[0] as Check;
    expect(check).toMatchObject({ status: 'not_run', date: null, evidence: null });
    expect(planned.tickets[id]).toContain('PANT-3513');
    expect(check.where).toContain('apps/receptionist/test/e2e/screen-rehearsal.test.ts (stand-ins only)');
  });
});
