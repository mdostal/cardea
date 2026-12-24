// Meetings UI tests load intake schemas. Keep server stores behind the apply handler.
import { z } from 'zod';
import { JUDGE_AREAS, type JudgeArea } from '../../calls/judge-facts.js';
import { SIM_CALLER_KINDS } from '../../intake/test-calls.js';

const count = z.number().int();
const areaField = z.enum(JUDGE_AREAS as [JudgeArea, ...JudgeArea[]]);

export const weakOutput = z.strictObject({ area: areaField, score: count, words: z.string(), add: z.string() });

export const rehearsalOutput = z.strictObject({
  callers: z.array(z.strictObject({ kind: z.enum(SIM_CALLER_KINDS), score: count })),
  score: count,
  areas: z.array(z.strictObject({ area: areaField, score: count })),
  floors: z.array(z.string()),
  rounds: count,
  applied: count,
  proposed: count,
  /** Approvals holding protected changes the loop drafted; they apply only once a person approves them. */
  held: z.array(z.string()),
  at_bar: z.boolean(),
  weak: z.array(weakOutput),
});

export const offerOutput = z.strictObject({
  items: z.array(z.strictObject({ id: z.string(), try: z.string(), expect: z.string() })),
  book: z.string(),
});

export const afterApplyOutput = z.strictObject({
  receptionist: z.string(),
  /** Null when the rehearsal could not run; `why` then says why and what to run. */
  rehearsal: rehearsalOutput.nullable(),
  why: z.string().nullable(),
  offer: offerOutput,
});

export type ReceptionistTestCalls = z.infer<typeof afterApplyOutput>;
