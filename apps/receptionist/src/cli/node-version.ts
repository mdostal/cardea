// Loaded before anything else in the CLI, so it must stay free of imports that an older Node cannot load.

/** The lowest Node release Cardea runs on; equals `engines.node` in package.json without the `>=`. */
export const MIN_NODE_VERSION = '24.15';

function parse(version: string): number[] | undefined {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Compares a Node version such as `v22.1.0` against a minimum such as `24.15`. */
export function checkNodeVersion(actual: string, min: string): { ok: true } | { ok: false; message: string } {
  const have = parse(actual);
  const need = parse(min);
  if (!need) throw new Error(`Invalid minimum Node version: ${min}`);
  const found = actual.trim().replace(/^v/, '');
  const fail = { ok: false as const, message: `Cardea needs Node ${min} or newer; found ${found}.` };
  if (!have) return fail;
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a > b) return { ok: true };
    if (a < b) return fail;
  }
  return { ok: true };
}
