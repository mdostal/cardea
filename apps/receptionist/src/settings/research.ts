// The research brief in calls the assistant hosts (PANT-3342): whether the public part of a booking's brief
// (PANT-3324) reaches the conversation, how much of it, and whether the assistant may suggest work from it. One
// block per role (a receptionist), with an override per meeting (`meetings.research`). Raising any of them is a
// protected change (D41): only a person at the terminal makes it.
import { z } from 'zod';

import {
  DEFAULT_RESEARCH,
  RESEARCH_DEPTHS,
  RESEARCH_IN_CALLS,
  type ResearchDepth,
  type ResearchInCalls,
  type ResearchSettings,
} from '../meetings/research-policy.js';

export {
  DEFAULT_RESEARCH,
  RESEARCH_DEPTHS,
  RESEARCH_IN_CALLS,
  type ResearchDepth,
  type ResearchInCalls,
  type ResearchOverride,
  type ResearchSettings,
  researchFor,
  researchInCall,
} from '../meetings/research-policy.js';

export const researchBlock = z.strictObject({
  in_calls: z
    .enum(RESEARCH_IN_CALLS, { error: () => 'research.in_calls must be off, when_hosting or always' })
    .optional(),
  depth: z.enum(RESEARCH_DEPTHS, { error: () => 'research.depth must be basic or deep' }).optional(),
  drive: z.boolean({ error: () => 'research.drive must be true or false' }).optional(),
});

export type ResearchBlock = z.infer<typeof researchBlock>;

/** The research settings a document holds, each one or its default. */
export function researchOf(document: object): ResearchSettings {
  const stored = (document as { research?: ResearchBlock }).research;
  return {
    in_calls: stored?.in_calls ?? DEFAULT_RESEARCH.in_calls,
    depth: stored?.depth ?? DEFAULT_RESEARCH.depth,
    drive: stored?.drive ?? DEFAULT_RESEARCH.drive,
  };
}

const IN_CALLS_RANK: Readonly<Record<ResearchInCalls, number>> = { off: 0, when_hosting: 1, always: 2 };

/** True when going from `from` to `to` lets more of the brief reach a conversation, or lets it steer. */
export const researchRaises = {
  in_calls: (from: ResearchInCalls, to: ResearchInCalls): boolean => IN_CALLS_RANK[to] > IN_CALLS_RANK[from],
  depth: (from: ResearchDepth, to: ResearchDepth): boolean => from === 'basic' && to === 'deep',
  drive: (from: boolean, to: boolean): boolean => !from && to,
};

/** What the wizard's role templates start from (PANT-3342): a sales role goes deep and drives, a screener stays basic. */
export function researchForTemplate(template: string): ResearchSettings {
  if (template === 'sales') return { in_calls: 'when_hosting', depth: 'deep', drive: true };
  return { ...DEFAULT_RESEARCH };
}
