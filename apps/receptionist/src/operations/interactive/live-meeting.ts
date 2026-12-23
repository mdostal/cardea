// `cardea check live meeting <slug>` (PANT-3224): the live check against a real Google Meet meeting. It
// books a real meeting, asks once at the terminal before it does, and drives signed-in browser profiles,
// so it is a terminal command only (operations/exclusions.ts) and has no API or MCP form. The check itself
// is scripts/live/meet-e2e.mjs in a Cardea checkout; this runs it with the terminal attached and returns
// its exit code. docs/live-meeting-check.md describes it.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHome } from '../../home/resolve.js';

export const LIVE_MEETING_SCRIPT = join('scripts', 'live', 'meet-e2e.mjs');

export interface LiveMeetingOptions {
  home?: string;
  attendee: string;
  testerProfile: string;
  record?: boolean;
}

export interface LiveMeetingIo {
  env: NodeJS.ProcessEnv;
  /** True when standard input and output are a terminal. */
  interactive: boolean;
  /** Where the search for the checkout starts. Default: this module. */
  from?: string;
  /** Test seam: runs the script and resolves with its exit code. */
  run?(command: string, args: readonly string[]): Promise<number>;
}

/** The check script of the Cardea checkout this build sits in, or undefined outside a checkout. */
export function liveMeetingScript(from = fileURLToPath(import.meta.url)): string | undefined {
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    const script = join(dir, LIVE_MEETING_SCRIPT);
    if (existsSync(script)) return script;
    if (dirname(dir) === dir) return undefined;
  }
}

/** The script's arguments for `slug`; the home is resolved here, so the script never reads the environment. */
export function liveMeetingArgs(script: string, slug: string, opts: LiveMeetingOptions, env: NodeJS.ProcessEnv) {
  const home = resolveHome({ ...(opts.home ? { flag: opts.home } : {}), env });
  return [
    script,
    slug,
    '--home',
    home,
    '--attendee',
    opts.attendee,
    '--tester-profile',
    resolve(opts.testerProfile),
    ...(opts.record === false ? ['--no-record'] : []),
  ];
}

const inherit = (command: string, args: readonly string[]) =>
  new Promise<number>((done, fail) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', fail);
    child.on('exit', (code) => done(code ?? 1));
  });

/** Runs the live check with this terminal attached; resolves with the script's exit code. */
export async function runLiveMeetingCheck(slug: string, opts: LiveMeetingOptions, io: LiveMeetingIo): Promise<number> {
  if (!io.interactive) throw new Error('cardea check live meeting books a real meeting: run it at a terminal.');
  const script = liveMeetingScript(io.from);
  if (script === undefined)
    throw new Error('cardea check live meeting runs from a Cardea checkout: scripts/live/meet-e2e.mjs is not here.');
  return (io.run ?? inherit)(process.execPath, liveMeetingArgs(script, slug, opts, io.env));
}
