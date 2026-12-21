import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

  describe('network errors from npm audit', () => {
    const exceptions = JSON.stringify({ exceptions: [] });

    /**
     * Runs the script against a stub `npm` that prints one scripted answer per call (the last answer
     * repeats), and returns the result with the number of times the stub was called.
     */
    function runWithStubNpm(answers: Array<{ stdout: string; stderr?: string; status: number }>) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-audit-retry-'));
      const exceptionsPath = join(dir, 'exceptions.json');
      writeFileSync(exceptionsPath, exceptions);
      const countPath = join(dir, 'calls');
      writeFileSync(countPath, '');
      answers.forEach((answer, index) => {
        writeFileSync(join(dir, `answer-${index}.out`), answer.stdout);
        writeFileSync(join(dir, `answer-${index}.err`), answer.stderr ?? '');
        writeFileSync(join(dir, `answer-${index}.status`), String(answer.status));
      });
      const stub = join(dir, 'npm');
      writeFileSync(
        stub,
        [
          '#!/usr/bin/env bash',
          `dir=${JSON.stringify(dir)}`,
          'echo call >> "$dir/calls"',
          'n=$(($(wc -l < "$dir/calls") - 1))',
          `last=${answers.length - 1}`,
          '[ "$n" -gt "$last" ] && n=$last',
          'cat "$dir/answer-$n.out"',
          'cat "$dir/answer-$n.err" >&2',
          'exit "$(cat "$dir/answer-$n.status")"',
        ].join('\n'),
      );
      chmodSync(stub, 0o755);
      const result = spawnSync(
        process.execPath,
        [script, '--npm', stub, '--retry-delay-ms', '0', '--exceptions', exceptionsPath, '--today', '2026-06-01'],
        { encoding: 'utf8' },
      );
      const calls = readFileSync(countPath, 'utf8').split('\n').filter(Boolean).length;
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls };
    }

    const timeout = JSON.stringify({
      error: {
        code: 'ETIMEDOUT',
        summary:
          'request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: read ETIMEDOUT',
      },
    });
    const clean = JSON.stringify(makeReport([]));

    for (const code of ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND']) {
      it(`retries once after ${code} and passes when the second run is clean`, () => {
        const result = runWithStubNpm([
          { stdout: JSON.stringify({ error: { code, summary: `audit endpoint failed: ${code}` } }), status: 1 },
          { stdout: clean, status: 0 },
        ]);
        expect(result.calls).toBe(2);
        expect(result.status).toBe(0);
        expect(result.stderr).toContain('retrying once');
        expect(result.stdout).toContain('audit-check: ok');
      });
    }

    it('retries once after an empty answer', () => {
      const result = runWithStubNpm([
        { stdout: '', status: 1 },
        { stdout: clean, status: 0 },
      ]);
      expect(result.calls).toBe(2);
      expect(result.status).toBe(0);
    });

    it('retries only once, then reports the network error as the failure', () => {
      const result = runWithStubNpm([{ stdout: timeout, status: 1 }]);
      expect(result.calls).toBe(2);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('npm audit returned an error');
    });

    it('does not retry a real finding, and still fails on it', () => {
      const finding = JSON.stringify(
        makeReport([{ id: 'GHSA-aaaa-bbbb-cccc', severity: 'high', pkg: 'pkg-a', title: 'a real high' }]),
      );
      const result = runWithStubNpm([
        { stdout: finding, status: 1 },
        { stdout: clean, status: 0 },
      ]);
      expect(result.calls).toBe(1);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('GHSA-aaaa-bbbb-cccc');
    });

    it('does not retry an error that is not a network error', () => {
      const result = runWithStubNpm([
        { stdout: JSON.stringify({ error: { code: 'E401', summary: 'unauthorized' } }), status: 1 },
        { stdout: clean, status: 0 },
      ]);
      expect(result.calls).toBe(1);
      expect(result.status).not.toBe(0);
    });
  });
});
