// Interactive terminal handlers for `cardea approvals list` and `cardea approve <id>` (F6b, D41).
// Lives under operations/interactive/ so cli/commands/approvals.ts stays a thin wrapper (B2.18).
import { userInfo } from 'node:os';
import { createTerminalApprovals } from '../../control/approvals/terminal.js';
import { resolveHome } from '../../home/resolve.js';
import type { CliRuntime } from '../commander.js';

function currentOsUser(): string {
  try {
    return userInfo().username || 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function runApprovalsList(
  opts: { home?: string },
  runtime: CliRuntime,
): Promise<{
  approvals: Array<{ id: string; operation: string; summary: string; surface: string; expires_at: string }>;
}> {
  const home = resolveHome({ flag: opts.home, env: runtime.env });
  const port = createTerminalApprovals({ home, ops: runtime.registry, services: runtime.services });
  const pending = await port.list();
  return {
    approvals: pending.map((p) => ({
      id: p.id,
      operation: p.operation,
      summary: p.summary,
      surface: p.surface,
      expires_at: new Date(p.expiresAt).toISOString(),
    })),
  };
}

export async function runApprove(
  id: string,
  opts: { home?: string },
  runtime: CliRuntime,
): Promise<{ approved: true; id: string; output: unknown }> {
  if (runtime.isTerminal !== true || runtime.ask === undefined) {
    throw new Error(
      'Refusing to approve: standard input and output must be an interactive terminal (TTY). There is no --yes override.',
    );
  }
  const home = resolveHome({ flag: opts.home, env: runtime.env });
  const port = createTerminalApprovals({ home, ops: runtime.registry, services: runtime.services });
  const pending = (await port.list()).find((p) => p.id === id);
  if (pending === undefined) {
    const res = await port.approve(id, currentOsUser());
    if (!res.ok) throw new Error(res.message);
    return { approved: true, id, output: res.output };
  }

  runtime.stdout(
    `Pending approval ${pending.id}\n` +
      `  Operation: ${pending.operation}\n` +
      `  Surface:   ${pending.surface}\n` +
      `  Expires:   ${new Date(pending.expiresAt).toISOString()}\n` +
      `  Change:    ${pending.summary}\n`,
  );
  const answer = await runtime.ask('Type "approve" to apply this change: ');
  if (answer.trim() !== 'approve') {
    throw new Error('Cancelled; nothing changed.');
  }
  const res = await port.approve(id, currentOsUser());
  if (!res.ok) throw new Error(res.message);
  return { approved: true, id, output: res.output };
}
