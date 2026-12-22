// The interactive terminal handler of `cardea approve <id>` (F6b, D41).
// Lives under operations/interactive/ so cli/commands/approvals.ts stays a thin wrapper (B2.18).
import { randomInt } from 'node:crypto';
import { userInfo } from 'node:os';
import { createTerminalApprovals } from '../../control/approvals/terminal.js';
import { resolveHome } from '../../home/resolve.js';
import { askTerminalSecrets, type CliRuntime, runTerminalSetup } from '../commander.js';
import { createOperationContext } from '../context.js';

function currentOsUser(): string {
  try {
    return userInfo().username || 'unknown';
  } catch {
    return 'unknown';
  }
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
  // The person approving sees what the call would do to what is stored now, when the operation can say.
  const operation = runtime.registry.get(pending.operation);
  if (operation?.confirm?.preview !== undefined) {
    const ctx = createOperationContext({
      home,
      via: 'cli',
      services: runtime.services,
      requestedVia: pending.surface,
    });
    const input = operation.input.parse(JSON.parse(pending.inputJson));
    runtime.stdout(`  ${await operation.confirm.preview(ctx, input)}\n`);
  }
  // A code-checked operation (D93) shows a one-time code here and applies only when it is typed back,
  // so a script cannot approve it by sending a fixed word.
  const code = operation?.terminalCode === true ? approvalCode() : undefined;
  const answer = await runtime.ask(
    code === undefined
      ? 'Type "approve" to apply this change: '
      : `Approval code: ${code}. Type it back to apply this change: `,
  );
  if (code !== undefined) {
    if (normaliseCode(answer) !== code) {
      await port.rejectCode(id, currentOsUser());
      throw new Error('That is not the code shown; cancelled, nothing changed.');
    }
  } else if (answer.trim() !== 'approve') {
    throw new Error('Cancelled; nothing changed.');
  }
  // An operation that needs protected values (a channel's token) asks for them now, at this terminal:
  // they were never part of the request an API or MCP client made, and they are not stored.
  let secrets: Awaited<ReturnType<typeof askTerminalSecrets>> | undefined;
  if (operation?.terminalSecrets !== undefined) {
    const parsed = operation.input.safeParse(JSON.parse(pending.inputJson));
    if (parsed.success) {
      await runTerminalSetup(operation, parsed.data, runtime, home);
      secrets = await askTerminalSecrets(operation, parsed.data, runtime);
    }
  }
  const res = await port.approve(id, currentOsUser(), {
    ...(secrets === undefined ? {} : { secrets }),
    ...(code === undefined ? {} : { codeConfirmed: true }),
  });
  if (!res.ok) throw new Error(res.message);
  return { approved: true, id, output: res.output };
}

/** Letters and digits that are hard to misread (no 0/O, 1/I/L, 5/S, 8/B, 2/Z). */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';

/** A fresh one-time approval code such as `KX4-M7R`, drawn per prompt. */
export function approvalCode(draw: (max: number) => number = randomInt): string {
  const pick = (n: number) => Array.from({ length: n }, () => CODE_ALPHABET[draw(CODE_ALPHABET.length)]).join('');
  return `${pick(3)}-${pick(3)}`;
}

function normaliseCode(answer: string): string {
  const compact = answer.trim().toUpperCase().replace(/[\s-]/g, '');
  return compact.length === 6 ? `${compact.slice(0, 3)}-${compact.slice(3)}` : compact;
}

/**
 * `cardea refuse <id>`: the person at the terminal turns a pending approval down. Nothing it asked for
 * happens, and any protected value held with it (a calendar link typed in the browser) is deleted.
 */
export async function runRefuse(
  id: string,
  opts: { home?: string },
  runtime: CliRuntime,
): Promise<{ refused: true; id: string }> {
  if (runtime.isTerminal !== true || runtime.ask === undefined) {
    throw new Error(
      'Refusing to decide: standard input and output must be an interactive terminal (TTY). There is no --yes override.',
    );
  }
  const home = resolveHome({ flag: opts.home, env: runtime.env });
  const port = createTerminalApprovals({ home, ops: runtime.registry, services: runtime.services });
  const pending = (await port.list()).find((p) => p.id === id);
  if (pending !== undefined) {
    runtime.stdout(
      `Pending approval ${pending.id}\n` +
        `  Operation: ${pending.operation}\n` +
        `  Surface:   ${pending.surface}\n` +
        `  Change:    ${pending.summary}\n`,
    );
    const answer = await runtime.ask('Type "refuse" to turn this change down: ');
    if (answer.trim() !== 'refuse') throw new Error('Cancelled; nothing changed.');
  }
  const res = await port.refuse(id, currentOsUser());
  if (!res.ok) throw new Error(res.message);
  return { refused: true, id };
}
