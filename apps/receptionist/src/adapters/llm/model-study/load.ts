// Reading one run of the model study from disk (PANT-2911): `<run>/llm.json`, the file the study writes into
// `docs/research/model-study/<date>/` and `latest/`. The file may hold more than the product reads (the study keeps its
// judges' agreement there too); only these fields are kept. Anything missing or malformed reads as no study, and the
// wizard falls back to its own short lists.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { StudyResults } from './ranking.js';

const count = z.number().finite().nonnegative();
const money = z.number().finite().nonnegative().nullable();

export const studyModelSchema = z.object({
  id: z.string().min(1),
  route: z.enum(['anthropic', 'google', 'openai', 'xai', 'gateway']),
  provider: z.enum(['openai', 'anthropic', 'google']).nullable(),
  sets: count,
  own: count,
  ownOf: count,
  other: count,
  otherOf: count,
  claims: count,
  claimsOf: count,
  questions: count,
  failed: count,
  waitMs: count,
  waitP90Ms: count,
  costCall: money,
  costReply: money,
});

export const studyResultsSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  models: z.array(studyModelSchema),
});

/** The file of the models inside a run directory. */
export const LLM_FILE = 'llm.json';

/** Checks parsed JSON against the shape of a study; undefined when it does not fit. */
export function parseStudy(value: unknown): StudyResults | undefined {
  const parsed = studyResultsSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Reads the study in `dir` (`latest/`, or a dated run); undefined when there is none or it is not usable. */
export function readStudy(dir: string): StudyResults | undefined {
  try {
    return parseStudy(JSON.parse(readFileSync(join(dir, LLM_FILE), 'utf8')));
  } catch {
    return undefined;
  }
}
