// biome-ignore-all lint/suspicious/noTemplateCurlyInString: planted workflows hold GitHub ${{ }} expressions
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ciInstallFindings,
  hardeningFindings,
  permissionTableFindings,
  readWorkflows,
  type WorkflowFile,
} from '../support/workflow-lint.js';

const root = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const workflows = readWorkflows(root('.github/workflows'));
const verifyScript = readFileSync(root('scripts/verify'), 'utf8');

const SHA = 'a'.repeat(40);

// A workflow that passes every rule; each planted case below breaks exactly one.
const clean = `
name: ci
on:
  pull_request:
    branches: [dev]
permissions:
  contents: read
jobs:
  ci:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@${SHA} # v1
        with:
          persist-credentials: false
      - run: scripts/verify
`;

const planted = (text: string): WorkflowFile => ({ name: 'ci', text });
const replaced = (from: string, to: string) => {
  expect(clean).toContain(from);
  return planted(clean.replace(from, to));
};

describe('workflow lint', () => {
  it('finds at least the ci workflow', () => {
    expect(workflows.map((w) => w.name)).toContain('ci');
  });

  it('every workflow passes the hardening rules', () => {
    expect(workflows.flatMap(hardeningFindings)).toEqual([]);
  });

  it('permissions match the per-workflow table', () => {
    expect(workflows.flatMap((w) => permissionTableFindings(w))).toEqual([]);
  });

  it('ci installs with --ignore-scripts', () => {
    const ci = workflows.find((w) => w.name === 'ci');
    expect(ci).toBeDefined();
    expect(ciInstallFindings(ci as WorkflowFile, verifyScript)).toEqual([]);
  });

  it('passes the clean in-memory workflow', () => {
    expect(hardeningFindings(planted(clean))).toEqual([]);
    expect(permissionTableFindings(planted(clean))).toEqual([]);
    expect(ciInstallFindings(planted(clean), 'npm ci --ignore-scripts\n')).toEqual([]);
  });
});

describe('planted violations fail the hardening rules', () => {
  const cases: [string, WorkflowFile][] = [
    ['action pinned by tag', replaced(`actions/checkout@${SHA}`, 'actions/checkout@v4')],
    ['action pinned by short SHA', replaced(`actions/checkout@${SHA}`, `actions/checkout@${'a'.repeat(7)}`)],
    ['docker:// action', replaced(`actions/checkout@${SHA} # v1`, 'docker://alpine:3')],
    [
      'reusable workflow by branch',
      replaced('    runs-on: ubuntu-24.04\n', '    uses: owner/repo/.github/workflows/x.yml@main\n'),
    ],
    ['job without timeout-minutes', replaced('    timeout-minutes: 10\n', '')],
    ['persist-credentials true', replaced('persist-credentials: false', 'persist-credentials: true')],
    ['persist-credentials missing', replaced('        with:\n          persist-credentials: false\n', '')],
    [
      'secret in an env',
      replaced(
        '      - run: scripts/verify',
        '      - run: scripts/verify\n        env:\n          T: ${{ secrets.TOKEN }}',
      ),
    ],
    ['secret by index', replaced('      - run: scripts/verify', "      - run: echo ${{ secrets['TOKEN'] }}")],
    ['job token', replaced('      - run: scripts/verify', '      - run: echo ${{ github.token }}')],
    [
      'secrets passed to a job',
      replaced('    timeout-minutes: 10\n', '    timeout-minutes: 10\n    secrets: inherit\n'),
    ],
    ['pull_request_target', replaced('  pull_request:\n', '  pull_request_target:\n')],
    ['workflow_run', replaced('  pull_request:\n    branches: [dev]\n', '  workflow_run:\n    workflows: [x]\n')],
    ['issue_comment', replaced('  pull_request:\n    branches: [dev]\n', '  issue_comment:\n')],
    ['trigger as a list', replaced('  pull_request:\n    branches: [dev]\n', '  - push\n  - pull_request_target\n')],
    ['id-token: write', replaced('  contents: read\n', '  contents: read\n  id-token: write\n')],
    ['github.event in run', replaced('run: scripts/verify', 'run: echo "${{ github.event.pull_request.title }}"')],
    ['github.event spaced in run', replaced('run: scripts/verify', 'run: echo "${{ toJSON( github.event ) }}"')],
    ['github.head_ref in run', replaced('run: scripts/verify', 'run: git checkout ${{ github.head_ref }}')],
    ['npm publish', replaced('run: scripts/verify', 'run: npm publish --access public')],
    ['gh release', replaced('run: scripts/verify', 'run: gh release create v1')],
    ['git push', replaced('run: scripts/verify', 'run: git push origin HEAD')],
    ['git tag', replaced('run: scripts/verify', 'run: git tag v1')],
  ];

  it.each(cases)('%s', (_label, workflow) => {
    expect(hardeningFindings(workflow)).not.toEqual([]);
  });
});

describe('planted violations fail the permission table', () => {
  const cases: [string, WorkflowFile][] = [
    ['workflow with no row', { name: 'deploy', text: clean }],
    ['missing permissions', replaced('permissions:\n  contents: read\n', '')],
    ['contents: write', replaced('  contents: read\n', '  contents: write\n')],
    ['extra permission', replaced('  contents: read\n', '  contents: read\n  issues: write\n')],
    ['write-all', replaced('permissions:\n  contents: read\n', 'permissions: write-all\n')],
    [
      'job widens permissions',
      replaced('    timeout-minutes: 10\n', '    timeout-minutes: 10\n    permissions:\n      contents: write\n'),
    ],
  ];

  it.each(cases)('%s', (_label, workflow) => {
    expect(permissionTableFindings(workflow)).not.toEqual([]);
  });
});

describe('planted violations fail the ci install rule', () => {
  const ok = 'npm ci --ignore-scripts\n';
  const cases: [string, WorkflowFile, string][] = [
    ['ci does not run verify', replaced('run: scripts/verify', 'run: npm test'), ok],
    ['ci runs plain npm ci', replaced('run: scripts/verify', 'run: |\n          npm ci\n          scripts/verify'), ok],
    [
      'ci runs npm install',
      replaced('run: scripts/verify', 'run: |\n          npm install\n          scripts/verify'),
      ok,
    ],
    ['verify runs plain npm ci', planted(clean), 'npm ci\n'],
    ['verify runs npm install', planted(clean), 'npm ci --ignore-scripts\nnpm install\n'],
  ];

  it.each(cases)('%s', (_label, workflow, script) => {
    expect(ciInstallFindings(workflow, script)).not.toEqual([]);
  });
});
