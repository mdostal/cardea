#!/usr/bin/env node
// Runs `npm audit --omit=dev --json` (or reads a saved report via --input),
// applies unexpired exceptions from scripts/audit-exceptions.json, fails on any
// expired exception (naming the entry), and fails on any remaining high or
// critical advisory. Lower severities are printed without failing.
//
//   node scripts/audit-check.mjs [--input <file>] [--exceptions <file>] [--today YYYY-MM-DD]

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_EXCEPTIONS = fileURLToPath(new URL('./audit-exceptions.json', import.meta.url));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GHSA_RE = /GHSA-[a-z0-9-]+/i;
const FAILING_SEVERITIES = new Set(['high', 'critical']);
const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

function fail(message, code = 2) {
  process.stderr.write(`audit-check: ${message}\n`);
  process.exit(code);
}

let options;
try {
  options = parseArgs({
    options: {
      input: { type: 'string' },
      exceptions: { type: 'string' },
      today: { type: 'string' },
    },
    allowPositionals: false,
  }).values;
} catch (error) {
  fail(
    `${error.message}\nusage: node scripts/audit-check.mjs [--input <file>] [--exceptions <file>] [--today YYYY-MM-DD]`,
  );
}

const today = options.today ?? new Date().toISOString().slice(0, 10);
if (!DATE_RE.test(today)) {
  fail(`invalid --today date "${today}"; expected YYYY-MM-DD`);
}

const exceptionsPath = options.exceptions ?? DEFAULT_EXCEPTIONS;
let exceptionsData;
try {
  exceptionsData = JSON.parse(readFileSync(exceptionsPath, 'utf8'));
} catch (error) {
  fail(`cannot read exceptions file ${exceptionsPath}: ${error.message}`);
}

if (!exceptionsData || !Array.isArray(exceptionsData.exceptions)) {
  fail(`exceptions file ${exceptionsPath} must contain { "exceptions": [...] }`);
}

const expired = [];
const activeExceptions = new Map();
for (const entry of exceptionsData.exceptions) {
  if (!entry || typeof entry.advisory !== 'string' || typeof entry.expires !== 'string') {
    fail(`invalid exception entry in ${exceptionsPath}`);
  }
  if (!DATE_RE.test(entry.expires)) {
    fail(`invalid expiry date "${entry.expires}" for ${entry.advisory}; expected YYYY-MM-DD`);
  }
  if (entry.expires < today) {
    expired.push(entry);
  } else {
    activeExceptions.set(entry.advisory, entry);
  }
}

let rawReport;
if (options.input !== undefined) {
  try {
    rawReport = readFileSync(options.input, 'utf8');
  } catch (error) {
    fail(`cannot read input file ${options.input}: ${error.message}`);
  }
} else {
  const result = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    fail(`failed to run npm audit: ${result.error.message}`);
  }
  rawReport = result.stdout;
}

let report;
try {
  report = JSON.parse(rawReport);
} catch (error) {
  fail(`failed to parse npm audit JSON: ${error.message}`);
}

if (report && typeof report === 'object' && report.error) {
  fail(`npm audit returned an error: ${report.error.summary ?? JSON.stringify(report.error)}`);
}

const advisories = new Map();
for (const [pkg, vuln] of Object.entries(report?.vulnerabilities ?? {})) {
  for (const via of vuln?.via ?? []) {
    if (typeof via !== 'object' || via === null) continue;
    const match = typeof via.url === 'string' ? GHSA_RE.exec(via.url) : null;
    const id = match ? match[0] : String(via.source ?? pkg);
    const severity = String(via.severity ?? vuln.severity ?? 'info').toLowerCase();
    const existing = advisories.get(id);
    if (!existing || (SEVERITY_RANK[severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0)) {
      advisories.set(id, {
        id,
        severity,
        package: String(via.name ?? pkg),
        title: String(via.title ?? ''),
      });
    }
  }
}

let failed = false;

for (const entry of expired) {
  process.stderr.write(`audit-check: expired exception ${entry.advisory} (expired ${entry.expires})\n`);
  failed = true;
}

for (const advisory of advisories.values()) {
  const exception = activeExceptions.get(advisory.id);
  if (exception) {
    process.stdout.write(
      `suppressed: ${advisory.id} (${advisory.severity}) ${advisory.package} - ${advisory.title} (expires ${exception.expires})\n`,
    );
    continue;
  }
  if (FAILING_SEVERITIES.has(advisory.severity)) {
    process.stderr.write(`FAIL: ${advisory.id} (${advisory.severity}) ${advisory.package} - ${advisory.title}\n`);
    failed = true;
  } else {
    process.stdout.write(`note: ${advisory.id} (${advisory.severity}) ${advisory.package} - ${advisory.title}\n`);
  }
}

if (failed) {
  process.exit(1);
}
process.stdout.write('audit-check: ok\n');
