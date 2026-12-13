import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/audit-check.mjs', import.meta.url));

function makeReport(
  items: Array<{ id: string; severity: string; pkg: string; title: string }>,
): Record<string, unknown> {
  const vulnerabilities: Record<string, unknown> = {};
  for (const item of items) {
    vulnerabilities[item.pkg] = {
      name: item.pkg,
      severity: item.severity,
      via: [
        {
          source: item.id,
          name: item.pkg,
          title: item.title,
          url: `https://github.com/advisories/${item.id}`,
          severity: item.severity,
        },
      ],
    };
  }
  return { auditReportVersion: 2, vulnerabilities };
}

function runAuditCheck(opts: {
  report: Record<string, unknown>;
  exceptions: Array<{ advisory: string; reason: string; expires: string }>;
  today: string;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-audit-check-'));
  const inputPath = join(dir, 'audit.json');
  const exceptionsPath = join(dir, 'exceptions.json');
  writeFileSync(inputPath, JSON.stringify(opts.report));
  writeFileSync(exceptionsPath, JSON.stringify({ exceptions: opts.exceptions }));
  const result = spawnSync(
    process.execPath,
    [script, '--input', inputPath, '--exceptions', exceptionsPath, '--today', opts.today],
    { encoding: 'utf8' },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('scripts/audit-check.mjs', () => {
  it('expired exception fails verify', () => {
    const result = runAuditCheck({
      report: makeReport([]),
      exceptions: [{ advisory: 'GHSA-1111-2222-3333', reason: 'temporary', expires: '2026-01-01' }],
      today: '2026-01-02',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GHSA-1111-2222-3333');
    expect(result.stderr).toContain('2026-01-01');
  });

  it('exception suppresses only its advisory', () => {
    const report = makeReport([
      { id: 'GHSA-aaaa-bbbb-cccc', severity: 'high', pkg: 'pkg-a', title: 'suppressed high' },
      { id: 'GHSA-dddd-eeee-ffff', severity: 'critical', pkg: 'pkg-b', title: 'unsuppressed critical' },
      { id: 'GHSA-0000-1111-2222', severity: 'moderate', pkg: 'pkg-c', title: 'moderate note' },
    ]);

    const suppressedOnly = runAuditCheck({
      report: makeReport([
        { id: 'GHSA-aaaa-bbbb-cccc', severity: 'high', pkg: 'pkg-a', title: 'suppressed high' },
        { id: 'GHSA-0000-1111-2222', severity: 'moderate', pkg: 'pkg-c', title: 'moderate note' },
      ]),
      exceptions: [{ advisory: 'GHSA-aaaa-bbbb-cccc', reason: 'waiting on upstream', expires: '2026-12-31' }],
      today: '2026-06-01',
    });
    expect(suppressedOnly.status).toBe(0);
    expect(suppressedOnly.stdout).toContain('suppressed: GHSA-aaaa-bbbb-cccc');
    expect(suppressedOnly.stdout).toContain('note: GHSA-0000-1111-2222');

    const withOtherHigh = runAuditCheck({
      report,
      exceptions: [{ advisory: 'GHSA-aaaa-bbbb-cccc', reason: 'waiting on upstream', expires: '2026-12-31' }],
      today: '2026-06-01',
    });
    expect(withOtherHigh.status).toBe(1);
    expect(withOtherHigh.stdout).toContain('suppressed: GHSA-aaaa-bbbb-cccc');
    expect(withOtherHigh.stderr).toContain('GHSA-dddd-eeee-ffff');
  });
});
