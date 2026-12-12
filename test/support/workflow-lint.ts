// Hardening rules for GitHub Actions workflows (B1.4). Every file under
// .github/workflows must pass them; the lint test plants one violation per
// rule on an in-memory workflow to prove each rule fails.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parse } from 'yaml';

type Map = Record<string, unknown>;

/**
 * The exact permissions each workflow may hold, keyed by file name without
 * extension. A workflow with no row fails. The guard row (F1b) and the
 * release-dry-run row (F7) are added by their own stories:
 *   guard: { contents: 'read', issues: 'write', 'pull-requests': 'read' }
 *   'release-dry-run': { contents: 'read' }
 */
export const WORKFLOW_PERMISSIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  ci: { contents: 'read' },
};

const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run', 'issue_comment'];

/** Untrusted event fields that must never be expanded inside a run step. */
const UNTRUSTED_IN_RUN =
  /\$\{\{[^}]*\bgithub\s*\.\s*(event\b|head_ref\b)|\$\{\{[^}]*\bgithub\s*\[\s*['"](event|head_ref)['"]/;

/** Commands that publish, release or write to the repository. */
const FORBIDDEN_COMMANDS: readonly [string, RegExp][] = [
  ['npm publish', /\bnpm\s+publish\b/],
  ['gh release', /\bgh\s+release\b/],
  ['git push', /\bgit\s+push\b/],
  ['git tag', /\bgit\s+tag\b/],
];

/** A secret reference in an expression: secrets.X, secrets['X'] or the job token. */
const SECRET_EXPRESSION = /\$\{\{[^}]*(\bsecrets\b|\bgithub\s*\.\s*token\b)/;

/** owner/repo[/path]@<40-hex commit SHA>. */
const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;

export interface WorkflowFile {
  name: string;
  text: string;
}

export function readWorkflows(dir: string): WorkflowFile[] {
  return readdirSync(dir)
    .filter((file) => ['.yml', '.yaml'].includes(extname(file)))
    .sort()
    .map((file) => ({ name: basename(file, extname(file)), text: readFileSync(join(dir, file), 'utf8') }));
}

function isMap(value: unknown): value is Map {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function triggersOf(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.filter((v): v is string => typeof v === 'string');
  return isMap(on) ? Object.keys(on) : [];
}

function permissionFindings(where: string, actual: unknown, expected: Readonly<Record<string, string>>): string[] {
  if (!isMap(actual)) return [`${where} permissions are ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`];
  const a = JSON.stringify(Object.entries(actual).sort());
  const e = JSON.stringify(Object.entries(expected).sort());
  return a === e ? [] : [`${where} permissions are ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`];
}

/** Every rule of B1.4 except the per-workflow table, which `permissionTableFindings` checks. */
export function hardeningFindings(workflow: WorkflowFile): string[] {
  const findings: string[] = [];
  const doc = parse(workflow.text) as unknown;
  if (!isMap(doc)) return [`${workflow.name}: not a YAML mapping`];

  for (const trigger of triggersOf(doc.on)) {
    if (FORBIDDEN_TRIGGERS.includes(trigger)) findings.push(`${workflow.name}: uses the ${trigger} trigger`);
  }
  if (SECRET_EXPRESSION.test(workflow.text)) findings.push(`${workflow.name}: references a secret`);
  if (/id-token\s*:\s*write/.test(workflow.text)) findings.push(`${workflow.name}: asks for id-token: write`);

  const jobs = isMap(doc.jobs) ? doc.jobs : {};
  if (Object.keys(jobs).length === 0) findings.push(`${workflow.name}: has no jobs`);
  for (const [id, job] of Object.entries(jobs)) {
    const where = `${workflow.name}: job ${id}`;
    if (!isMap(job)) {
      findings.push(`${where} is not a mapping`);
      continue;
    }
    if (!('timeout-minutes' in job)) findings.push(`${where} has no timeout-minutes`);
    if ('secrets' in job) findings.push(`${where} passes secrets`);
    if (typeof job.uses === 'string') findings.push(...usesFindings(where, job.uses));
    const steps = Array.isArray(job.steps) ? job.steps : [];
    steps.forEach((step: unknown, index) => {
      if (!isMap(step)) return;
      const at = `${where} step ${index + 1}`;
      if (typeof step.uses === 'string') {
        findings.push(...usesFindings(at, step.uses));
        if (/^actions\/checkout@/.test(step.uses)) {
          const creds = isMap(step.with) ? step.with['persist-credentials'] : undefined;
          if (creds !== false && creds !== 'false')
            findings.push(`${at} checks out without persist-credentials: false`);
        }
      }
      if (typeof step.run === 'string') {
        if (UNTRUSTED_IN_RUN.test(step.run)) findings.push(`${at} expands github.event or github.head_ref in run`);
        for (const [command, pattern] of FORBIDDEN_COMMANDS) {
          if (pattern.test(step.run)) findings.push(`${at} runs ${command}`);
        }
      }
    });
  }
  return findings;
}

function usesFindings(where: string, uses: string): string[] {
  if (uses.startsWith('docker://')) return [`${where} uses a docker:// action`];
  if (uses.startsWith('./')) return [];
  return PINNED_ACTION.test(uses) ? [] : [`${where} uses ${uses}, not pinned by a 40-hex SHA`];
}

/** The workflow has a row in the table and its permissions, top-level and per job, match it exactly. */
export function permissionTableFindings(
  workflow: WorkflowFile,
  table: Readonly<Record<string, Readonly<Record<string, string>>>> = WORKFLOW_PERMISSIONS,
): string[] {
  const expected = table[workflow.name];
  if (!expected) return [`${workflow.name}: has no row in the permission table`];
  const doc = parse(workflow.text) as unknown;
  if (!isMap(doc)) return [`${workflow.name}: not a YAML mapping`];
  const findings = permissionFindings(`${workflow.name}:`, doc.permissions, expected);
  for (const [id, job] of Object.entries(isMap(doc.jobs) ? doc.jobs : {})) {
    if (isMap(job) && 'permissions' in job) {
      findings.push(...permissionFindings(`${workflow.name}: job ${id}`, job.permissions, expected));
    }
  }
  return findings;
}

/**
 * ci runs scripts/verify, and every npm install, in the workflow and in the
 * script it runs, is `npm ci --ignore-scripts`.
 */
export function ciInstallFindings(workflow: WorkflowFile, verifyScript: string): string[] {
  const findings: string[] = [];
  const doc = parse(workflow.text) as unknown;
  const jobs = isMap(doc) && isMap(doc.jobs) ? doc.jobs : {};
  const runs: string[] = [];
  for (const job of Object.values(jobs)) {
    if (!isMap(job) || !Array.isArray(job.steps)) continue;
    for (const step of job.steps) if (isMap(step) && typeof step.run === 'string') runs.push(step.run);
  }
  if (!runs.some((run) => /(^|\s)(\.\/)?scripts\/verify\b/.test(run))) findings.push('ci does not run scripts/verify');
  const check = (where: string, text: string) => {
    for (const line of text.split('\n')) {
      if (/^\s*#/.test(line)) continue;
      if (/\bnpm\s+(install|i|add)\b/.test(line)) findings.push(`${where} installs with npm install: ${line.trim()}`);
      if (/\bnpm\s+ci\b/.test(line) && !/--ignore-scripts\b/.test(line)) {
        findings.push(`${where} runs npm ci without --ignore-scripts: ${line.trim()}`);
      }
    }
  };
  runs.forEach((run) => {
    check('ci.yml', run);
  });
  check('scripts/verify', verifyScript);
  if (!/\bnpm\s+ci\s+--ignore-scripts\b/.test(verifyScript))
    findings.push('scripts/verify does not run npm ci --ignore-scripts');
  return findings;
}
