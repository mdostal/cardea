// The verifier adapter for Portunus (`docs/approval-proofs.md`). It runs `portunus proof issue` and writes the
// challenge's payload and the person's code to its standard input, the only place the code is ever written.
// The code is never an argument, never in the environment, and never in what this adapter returns or logs.
// Portunus's `message` on a failure is dropped; only its reason word comes back.
import { spawn as nodeSpawn } from 'node:child_process';
import type { IssueInput, IssueOutcome, ProofVerifier } from './contract.js';
import { revealSealed } from './sealed.js';

export const PORTUNUS_ISSUE_FORMAT = 'portunus.proof-issue/1';
export const PORTUNUS_TIMEOUT_MS = 10_000;

export interface SpawnedProcess {
  readonly stdin: { end(chunk: string): void };
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): void };
  on(event: 'close', listener: (code: number | null) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  kill(): void;
}

export type Spawner = (command: string, args: readonly string[]) => SpawnedProcess;

export interface PortunusVerifierOptions {
  /** The command and its leading arguments, `portunus proof` by default. `issue` is added. */
  readonly command?: readonly string[];
  readonly spawn?: Spawner;
  readonly timeoutMs?: number;
}

const defaultSpawn: Spawner = (command, args) =>
  nodeSpawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'] }) as unknown as SpawnedProcess;

export function createPortunusVerifier(options: PortunusVerifierOptions = {}): ProofVerifier {
  const [command = 'portunus', ...lead] = options.command ?? ['portunus', 'proof'];
  const spawn = options.spawn ?? defaultSpawn;
  const timeoutMs = options.timeoutMs ?? PORTUNUS_TIMEOUT_MS;

  return {
    issue: (input: IssueInput) =>
      new Promise<IssueOutcome>((resolve) => {
        let out = '';
        let settled = false;
        const done = (outcome: IssueOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(outcome);
        };
        let child: SpawnedProcess;
        try {
          child = spawn(command, [...lead, 'issue']);
        } catch {
          resolve({ ok: false, reason: 'unavailable' });
          return;
        }
        const timer = setTimeout(() => {
          child.kill();
          done({ ok: false, reason: 'timeout' });
        }, timeoutMs);
        child.stdout.on('data', (chunk) => {
          out += chunk.toString();
        });
        child.on('error', () => done({ ok: false, reason: 'unavailable' }));
        child.on('close', (code) => done(parseIssue(out, code)));
        child.stdin.end(
          JSON.stringify({
            format: PORTUNUS_ISSUE_FORMAT,
            payload: input.payload,
            payloadHash: input.payloadHash,
            answers: input.answers.map((a) => ({ method: a.method, code: revealSealed(a.code) })),
          }),
        );
      }),
  };
}

function parseIssue(out: string, code: number | null): IssueOutcome {
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = JSON.parse(out) as Record<string, unknown>;
  } catch {
    parsed = undefined;
  }
  if (code !== 0 || !parsed || !parsed.proof) {
    const reason =
      typeof parsed?.error === 'string' && /^[a-z0-9-]{1,40}$/.test(parsed.error) ? parsed.error : 'refused';
    return { ok: false, reason };
  }
  return {
    ok: true,
    value: {
      proof: parsed.proof,
      method: typeof parsed.method === 'string' ? parsed.method : 'unknown',
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
    },
  };
}
