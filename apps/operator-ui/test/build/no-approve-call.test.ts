// @vitest-environment node
// No OPERATION approves (D41), so nothing with a token but no person can: no approve operation name or route appears
// in the UI source, the client's operation list or the built bundle. The one place that decides is the signed-in
// person's own client (`api/person.ts`, D110), called from the buttons of `ApproveHere` only. `meetings.approve`
// lets one held meeting in and is no approval of D41.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const src = join(root, 'src');
let outDir = '';

/** An operation name ending in a decision verb, e.g. `approvals.approve`, `approval.reject`, `approve`. */
const DECIDING_NAME = /^(?:[a-z_]+\.)*(?:approve|reject|accept|deny|apply|decide)$/;

/** How an approve call could look in source or bundle text. */
const FORBIDDEN = [
  /operations\/[a-z_.%0-9]*(?:approve|reject|deny)/i, // a route
  // An operation name as a literal. Names are lower case; "Approve" is the label of a button.
  /["'`](?:[a-z_]+\.)*(?:approve|reject|deny)["'`]/,
  /\bapprovals?\.(?:approve|reject|accept|deny|apply|decide)\b/i, // a dotted operation name
  /ApprovalsPort/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/**
 * Operations with such a name that the Meetings, Waiting replies and Interviews screens call (none is a D41
 * approval: `intake.apply` asks for the batch, and from the browser it only creates a pending approval). Settings,
 * Improve for others calls `share.approve`, which from a browser only creates the pending approval for one share
 * (PANT-3499), decided in `ApproveHere`.
 */
const ALLOWED_APPROVE_OPS = [
  'intake.apply',
  'meetings.approve',
  'booking.approve',
  'replies.approve',
  'share.approve',
  // Asks only (PANT-3529): the update waits for `cardea approve <id>` at a terminal, never for the page.
  'update.apply',
] as const;

function scan(dir: string): string[] {
  const found: string[] = [];
  for (const file of files(dir)) {
    let text = readFileSync(file, 'utf8');
    for (const allowed of ALLOWED_APPROVE_OPS) {
      text = text.replaceAll(new RegExp(`(["'\`])${allowed}\\1`, 'g'), '""');
    }
    for (const pattern of FORBIDDEN) {
      const match = pattern.exec(text);
      if (match) found.push(`${relative(dir, file)}: ${match[0]}`);
    }
  }
  return found;
}

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'operator-ui-approve-scan-'));
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root,
      configFile: join(root, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}, 120_000);

describe('UI.83 no approve operation', () => {
  it('only the signed-in person decides', () => {
    // The client's operation list: every name in `Operations`.
    const operations = readFileSync(join(src, 'api', 'operations.ts'), 'utf8');
    const body = /export interface Operations \{([\s\S]*?)\n\}/.exec(operations)?.[1] ?? '';
    const names = [...body.matchAll(/^\s*'([^']+)':/gm)].map((match) => match[1] as string);
    expect(names).toContain('approvals.list');
    expect(names.filter((name) => DECIDING_NAME.test(name))).toEqual([...ALLOWED_APPROVE_OPS]);

    // The source and the built bundle.
    expect(scan(src)).toEqual(["api/person.ts: 'approve'"]);
    const callers = files(src).filter((file) => /person\s*\.approve\(/.test(readFileSync(file, 'utf8')));
    expect(callers.map((file) => relative(src, file))).toEqual(['app/ApproveHere.tsx']);
    const bundle = files(outDir).filter((file) => file.endsWith('.js'));
    expect(bundle.length).toBeGreaterThan(0);
    const built = bundle.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(built.match(/["'`]approve["'`]/g)).toHaveLength(1);
    expect(scan(outDir).every((found) => /["'`]approve["'`]$/.test(found))).toBe(true);
    // The terminal command is text, and it is in the bundle.
    expect(bundle.some((file) => readFileSync(file, 'utf8').includes('cardea approve '))).toBe(true);
  });
});
