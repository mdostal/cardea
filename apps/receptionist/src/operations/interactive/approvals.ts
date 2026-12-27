// The interactive terminal handler of `cardea approve <id>` (F6b, D41, D93).
// Lives under operations/interactive/ so cli/commands/approvals.ts stays a thin wrapper (B2.18).
import { randomInt } from 'node:crypto';
import { userInfo } from 'node:os';
import { describeTargetChange, targetChangedSince } from '../../control/approvals/gate.js';
import { createTerminalApprovals } from '../../control/approvals/terminal.js';
import { resolveHome } from '../../home/resolve.js';
import { askTerminalSecrets, type CliRuntime, runTerminalSetup } from '../commander.js';
import { createOperationContext } from '../context.js';
import { outdatedReason } from '../registry.js';

const APPROVAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const APPROVAL_CODE_LENGTH = 6;

/** Generates a fresh short code for a single `cardea approve` terminal prompt (D93). */
export function newApprovalCode(draw: (max: number) => number = (max) => randomInt(max)): string {
  let code = '';
  for (let i = 0; i < APPROVAL_CODE_LENGTH; i += 1) {
    code += APPROVAL_CODE_ALPHABET[draw(APPROVAL_CODE_ALPHABET.length)];
  }
  return code;
}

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

  const code = newApprovalCode();
  const operation = runtime.registry.get(pending.operation);
  const check = { home, services: runtime.services };
  const outdated = await outdatedReason(operation, check, JSON.parse(pending.inputJson));
  if (outdated !== undefined) throw new Error(`${outdated} Remove it with cardea refuse ${id}.`);
  const asked =
    (await operation?.approvalDetails?.(operation.input.parse(JSON.parse(pending.inputJson)) as never, check)) ?? [];
  // What it would change was changed since it was asked: both values, before the code (PANT-3542).
  const changed = await targetChangedSince(operation, pending, check);
  runtime.stdout(
    `Pending approval ${pending.id}\n` +
      `  Operation: ${pending.operation}\n` +
      `  Surface:   ${pending.surface}\n` +
      `  Expires:   ${new Date(pending.expiresAt).toISOString()}\n` +
      `  Change:    ${pending.summary}\n` +
      asked.map((line) => `    - ${line}\n`).join('') +
      (changed === undefined ? '' : `  Changed:   ${describeTargetChange(changed)}\n`) +
      `  Code:      ${code}\n`,
  );
  // The person approving sees what the call would do to what is stored now, when the operation can say.
  if (operation?.confirm?.preview !== undefined && asked.length === 0) {
    const ctx = createOperationContext({
      home,
      via: 'cli',
      services: runtime.services,
      requestedVia: pending.surface,
    });
    const input = operation.input.parse(JSON.parse(pending.inputJson));
    runtime.stdout(`  ${await operation.confirm.preview(ctx, input)}\n`);
  }
  if (operation?.confirm?.batch) {
    const input = operation.input.parse(JSON.parse(pending.inputJson));
    const review = await operation.confirm.batch({ home, services: runtime.services }, input);
    if (review.summary !== pending.summary) throw new Error('Setup changed. Request a fresh approval.');
  }
  const answer = await runtime.ask(`Type "${code}" to apply this change: `);
  if (answer.trim().toUpperCase() !== code) {
    // A code-checked operation records the wrong code, so the attempt is on the audit trail.
    if (operation?.terminalCode === true) await port.rejectCode(id, currentOsUser());
    throw new Error('Cancelled; nothing changed.');
  }
  // An operation that needs protected values (a channel's token) asks for them now, at this terminal:
  // they were never part of the request an API or MCP client made, and they are not stored.
  let secrets: Awaited<ReturnType<typeof askTerminalSecrets>> | undefined;
  if (operation?.terminalSecrets || operation?.confirm?.batch) {
    const parsed = operation.input.safeParse(JSON.parse(pending.inputJson));
    if (parsed.success) {
      await runTerminalSetup(operation, parsed.data, runtime, home);
      secrets = await askTerminalSecrets(operation, parsed.data, runtime, home);
    }
  }
  const res = await port.approve(id, currentOsUser(), {
    ...(secrets === undefined ? {} : { secrets }),
    codeConfirmed: true,
  });
  if (!res.ok) throw new Error(res.message);
  return { approved: true, id, output: res.output };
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

/**
 * `cardea ask-again <id>` (PANT-3542): the person at the terminal asks again for a change whose request ran out.
 * It is checked again against today's settings and becomes a new pending approval; nothing is applied. There is
 * no API or MCP form (D41): a helper can never ask again for its own change.
 */
export async function runAskAgain(
  id: string,
  opts: { home?: string },
  runtime: CliRuntime,
): Promise<{ asked_again: true; id: string; new_id: string; expires_at: string; next: string }> {
  if (runtime.isTerminal !== true || runtime.ask === undefined) {
    throw new Error(
      'Refusing to ask again: standard input and output must be an interactive terminal (TTY). There is no --yes override.',
    );
  }
  const home = resolveHome({ flag: opts.home, env: runtime.env });
  const port = createTerminalApprovals({ home, ops: runtime.registry, services: runtime.services });
  const ranOut = (await port.ranOut()).find((p) => p.id === id);
  if (ranOut !== undefined) {
    runtime.stdout(
      `Ran out ${ranOut.id}\n` +
        `  Operation: ${ranOut.operation}\n` +
        `  Surface:   ${ranOut.surface}\n` +
        `  Ran out:   ${new Date(ranOut.expiresAt).toISOString()}\n` +
        `  Change:    ${ranOut.summary}\n`,
    );
    const answer = await runtime.ask('Type "ask" to ask for this change again; it still needs approving: ');
    if (answer.trim().toLowerCase() !== 'ask') throw new Error('Cancelled; nothing was asked.');
  }
  const res = await port.askAgain(id, currentOsUser());
  if (!res.ok) throw new Error(res.message);
  return {
    asked_again: true,
    id,
    new_id: res.approval.id,
    expires_at: new Date(res.approval.expiresAt).toISOString(),
    next: `cardea approve ${res.approval.id}`,
  };
}
