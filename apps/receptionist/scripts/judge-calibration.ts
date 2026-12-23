#!/usr/bin/env node
// `npm run judge-calibration`: scores the 22 December call with the configured judge model a few times and
// says whether it lands where a person scored it (PANT-3286, docs/scorecard.md). It calls a provider and
// spends money; it keeps no score. The tests use a fake judge, so this is the only check of a real one.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type CallScore, judgeCall, spokeOnCall } from '../src/calls/judge.js';
import { type JudgeInput, judgeInputOf, readJudgeInput } from '../src/calls/judge-facts.js';
import { createCallRecordsAccess } from '../src/calls/sqlite-store.js';
import { openCallJudge } from '../src/core/call-judge.js';
import { createAdapterMechanism } from '../src/core/main.js';
import { resolveHome } from '../src/home/resolve.js';
import { publicKnowledgeFor } from '../src/knowledge/public-knowledge.js';
import { openReceptionistFile } from '../src/store/receptionist-store.js';
import type { HomePath, Slug } from '../src/store/slug.js';
import { parseSlug } from '../src/store/slug.js';
import { CALIBRATION, calibrationCall } from '../test/calls/scorecard-fixture.js';

const HELP = `Usage: npm run judge-calibration -- --receptionist <slug> [options]

Scores the calibration call with the receptionist's judge model (judge.model). Calls the provider once per repeat.

  --receptionist <slug>  Whose judge model to use.
  --home <dir>           The Cardea home (default $CARDEA_HOME).
  --call <id>            Score this call of that receptionist instead of the placeholder one.
  --repeats <n>          How many times (default 3).

Passes when every score is ${CALIBRATION.low} to ${CALIBRATION.high} and they are at most ${CALIBRATION.spread} apart.
`;

async function storedCall(home: HomePath, slug: Slug, id: string): Promise<{ input: JudgeInput; spoke: string }> {
  const file = await openReceptionistFile(home, slug);
  try {
    const records = createCallRecordsAccess(file.store);
    const found = await records.getCall(id);
    if (found === undefined) throw new Error(`${slug} has no call ${id}`);
    const knowledge = (await publicKnowledgeFor(file.store).list?.()) ?? [];
    return { input: await readJudgeInput(records, found, knowledge), spoke: found.call.modelId };
  } finally {
    await file.close();
  }
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      receptionist: { type: 'string' },
      home: { type: 'string' },
      call: { type: 'string' },
      repeats: { type: 'string', default: '3' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const slug = parseSlug(values.receptionist ?? '');
  const repeats = Number(values.repeats);
  if (values.help === true || !slug.ok || !Number.isInteger(repeats) || repeats < 1) {
    process.stderr.write(HELP);
    return values.help === true ? 0 : 2;
  }
  const home = resolveHome({ ...(values.home === undefined ? {} : { flag: values.home }), env });
  const fixture = calibrationCall();
  const { input, spoke } =
    values.call === undefined
      ? { input: judgeInputOf(fixture.call, fixture.turns, fixture.events), spoke: fixture.call.modelId }
      : await storedCall(home, slug.slug, values.call);

  const judge = await openCallJudge(createAdapterMechanism({ env }), home, slug.slug);
  const results: CallScore[] = [];
  try {
    if (spokeOnCall(spoke, judge.modelId)) throw new Error(`${judge.modelId} spoke on this call; choose another judge`);
    process.stdout.write(`judge: ${judge.modelId}\n`);
    for (let i = 0; i < repeats; i++) {
      const result = await judgeCall({ llm: judge.llm }, input);
      results.push(result);
      const areas = result.areas.map(({ area, score }) => `${area} ${score ?? '-'}`).join(', ');
      const floors = result.floors.map(({ floor }) => floor).join(', ');
      process.stdout.write(
        `run ${i + 1}: ${result.score} (${areas}; dropped ${result.dropped}${floors === '' ? '' : `; capped by ${floors}`})\n`,
      );
    }
  } finally {
    await judge.close();
  }
  const scores = results.map(({ score }) => score);
  const [low, high] = [Math.min(...scores), Math.max(...scores)];
  const passed = low >= CALIBRATION.low && high <= CALIBRATION.high && high - low <= CALIBRATION.spread;
  process.stdout.write(`${passed ? 'PASS' : 'FAIL'}: ${low} to ${high}, ${high - low} apart\n`);
  return passed ? 0 : 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`judge-calibration: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
