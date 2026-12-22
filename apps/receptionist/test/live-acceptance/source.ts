// Where a live `scripts/live-acceptance --spend` run takes its providers from (PANT-2788): the setup
// wizard's own home, read with the built `cardea` and the local secret backend. Nothing else is asked
// for (D45). `--from <home>` names the home (default: CARDEA_HOME, else the XDG data directory, as
// `cardea` itself resolves it) and `--slug` the receptionist when the home has several on Plivo.
import { execFile } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHome } from '../../src/home/resolve.js';
import { INSTANCE_DB } from '../../src/store/system-store.js';
import { type WizardKeys, wizardKeys } from './keys.js';
import { modelAnswers, refusal, type WizardFound, type WizardReceptionist } from './ready.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const cliEntry = join(repoRoot, 'apps/receptionist/dist/cli/main.js');

export interface LiveSource {
  home: string;
  slug: string;
  keys: WizardKeys;
  /** The model the wizard chose, as setup answers: adapter and non-secret settings. */
  model: Record<string, string>;
}

/** Thrown when the wizard does not hold what a live run uses; `lines` say what and how to give it. */
export class Refused extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join('\n'));
    this.name = 'Refused';
  }
}

/** `cardea <args> --json` on the wizard home, with nothing of this process but PATH and HOME. */
function cardeaJson<T>(home: string, args: string[]): Promise<T | undefined> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [cliEntry, ...args, '--json'],
      { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', CARDEA_HOME: home }, timeout: 60_000 },
      (error, out) => {
        if (error) return done(undefined);
        try {
          done(JSON.parse(out) as T);
        } catch {
          done(undefined);
        }
      },
    );
  });
}

const onPlivo = (r: WizardReceptionist) =>
  r.adapters.some((a) => a.adapter === 'numbers.plivo' || a.adapter === 'channel.phone-plivo');

/** What the wizard home holds for a live run; throws `Refused` when something is missing. */
export async function liveSource(scratch: string): Promise<LiveSource> {
  const home = resolveHome({ flag: process.env.CARDEA_LIVE_FROM || undefined, env: process.env });
  const found: WizardFound = {
    home,
    homeExists: existsSync(join(home, INSTANCE_DB)),
    plivoReceptionists: [],
    keys: { plivoAuthId: false, plivoAuthToken: false, deepgram: false },
    publicAddress:
      Boolean(process.env.CARDEA_LIVE_PUBLIC_URL && process.env.CARDEA_LIVE_PROXY_PORT) ||
      process.env.CARDEA_LIVE_HAS_CLOUDFLARED === '1',
    missingTools: (process.env.CARDEA_LIVE_MISSING_TOOLS ?? '').split(' ').filter(Boolean),
  };
  let keys: WizardKeys = { deepgram: false, answers: {} };
  if (found.homeExists) {
    const listed = await cardeaJson<{ receptionists: { slug: string }[] }>(home, ['receptionist', 'list']);
    const all: WizardReceptionist[] = [];
    for (const { slug } of listed?.receptionists ?? []) {
      const shown = await cardeaJson<{ adapters: WizardReceptionist['adapters'] }>(home, ['settings', 'show', slug]);
      if (shown) all.push({ slug, adapters: shown.adapters });
    }
    const plivo = all.filter(onPlivo);
    found.plivoReceptionists = plivo.map((r) => r.slug);
    const wanted = process.env.CARDEA_LIVE_SLUG;
    const chosen = wanted ? plivo.find((r) => r.slug === wanted) : plivo.length === 1 ? plivo[0] : undefined;
    if (chosen) {
      found.receptionist = chosen;
      const llm = chosen.adapters.find((a) => a.capability === 'llm')?.adapter ?? undefined;
      keys = await wizardKeys(home, { slug: chosen.slug, ...(llm ? { llm } : {}) }, scratch);
      found.keys = { plivoAuthId: !!keys.authId, plivoAuthToken: !!keys.authToken, deepgram: keys.deepgram };
    }
  }
  const lines = refusal(found);
  const model = found.receptionist && modelAnswers(found.receptionist);
  if (lines.length > 0 || !found.receptionist || !model) throw new Refused(lines);
  return { home, slug: found.receptionist.slug, keys, model };
}

/** Writes a refusal where the wrapper prints it from (CARDEA_LIVE_REFUSAL), so it is not lost in test output. */
export function reportRefusal(error: unknown): void {
  const file = process.env.CARDEA_LIVE_REFUSAL;
  if (file && error instanceof Refused) writeFileSync(file, `${error.lines.join('\n')}\n`, { mode: 0o600 });
}
