#!/usr/bin/env node
// `npm run model-study`: reruns the receptionist model study and publishes it to docs/research/model-study/.
// See docs/research/model-study/README.md. A real run calls providers and spends money up to `--cap`; `--dry-run` calls
// no one and writes nothing.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_CAP_USD, DEFAULT_SETS } from './config.js';
import { storedFromHome } from './keys.js';
import type { RunKind } from './plan.js';
import { STUDY_DIR } from './publish.js';
import { readTestset, runStudy, type StudyOptions } from './study.js';

const HELP = `Usage: npm run model-study -- [options]

Reruns the receptionist model study: language models, transcribers, voices and realtime models.

  --dry-run            List what would run and the cost estimate. Calls no one, writes nothing.
  --cap <usd>          Stop when this much has been spent on providers (default ${DEFAULT_CAP_USD}).
  --sets <n>           Separately built memories per language model; scores are averaged (default ${DEFAULT_SETS}).
  --only <kinds>       Comma list of: llm, stt, tts, realtime (default all).
  --models <ids>       Comma list: run only these language models, by id.
  --add <gateway ids>  Comma list of vendor/model ids to add to the list now.
  --date <YYYY-MM-DD>  Folder name of the run (default today, UTC).
  --out <dir>          Where results go (default docs/research/model-study).
  --keep-audio         Keep the voice and caller samples in the run folder.
  --no-latest          Write the dated folder but leave latest/ and the shipped snapshot alone.
  --home <dir>         A Cardea home whose wizard-stored keys may be used (default $CARDEA_HOME).
  --receptionist <s>   The receptionist of that home to read keys from (default the first).

Keys come from the environment (ANTHROPIC_API_KEY, GEMINI_API_KEY, AI_GATEWAY_API_KEY, XAI_API_KEY; or the same
name with _FILE holding a path) or from the setup wizard's stored settings. Nothing is written to the results.
`;

const KINDS: readonly RunKind[] = ['llm', 'stt', 'tts', 'realtime'];
const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: Record<string, { type: 'string' | 'boolean' }> }>>;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        'dry-run': { type: 'boolean' },
        cap: { type: 'string' },
        sets: { type: 'string' },
        only: { type: 'string' },
        models: { type: 'string' },
        add: { type: 'string' },
        date: { type: 'string' },
        out: { type: 'string' },
        'keep-audio': { type: 'boolean' },
        'no-latest': { type: 'boolean' },
        home: { type: 'string' },
        receptionist: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${HELP}`);
    return 2;
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  if (v.help === true) {
    process.stdout.write(HELP);
    return 0;
  }
  const only = list(v.only as string | undefined) as RunKind[];
  const bad = only.filter((kind) => !KINDS.includes(kind));
  const cap = v.cap === undefined ? DEFAULT_CAP_USD : Number(v.cap);
  const sets = v.sets === undefined ? DEFAULT_SETS : Number(v.sets);
  const date = (v.date as string | undefined) ?? new Date().toISOString().slice(0, 10);
  if (bad.length > 0 || !(cap >= 0) || !Number.isInteger(sets) || sets < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    process.stderr.write(
      `Check the options: ${bad.length > 0 ? `unknown kind ${bad.join(', ')}; ` : ''}--cap needs a number, --sets a whole number from 1, --date YYYY-MM-DD.\n\n${HELP}`,
    );
    return 2;
  }
  const options: StudyOptions = {
    date,
    capUsd: cap,
    sets,
    ...(only.length === 0 ? {} : { only }),
    models: list(v.models as string | undefined),
    add: list(v.add as string | undefined),
    keepAudio: v['keep-audio'] === true,
    out: (v.out as string | undefined) ?? STUDY_DIR,
    dryRun: v['dry-run'] === true,
    promote: v['no-latest'] !== true,
  };
  const home = (v.home as string | undefined) ?? env.CARDEA_HOME;
  const stored =
    home === undefined || options.dryRun
      ? undefined
      : await storedFromHome({ home, slug: (v.receptionist as string | undefined) ?? 'studio', env });
  try {
    const outcome = await runStudy(options, {
      env,
      log: (line) => process.stderr.write(`${line}\n`),
      stored,
      testset: readTestset(join(fileURLToPath(new URL('.', import.meta.url)), 'testset.json')),
    });
    process.stdout.write(outcome.text);
    return outcome.run !== undefined && outcome.dir === undefined ? 1 : 0;
  } catch (error) {
    process.stderr.write(`model-study: ${(error as Error).message}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
