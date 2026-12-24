// The research brief in calls the assistant hosts (PANT-3342): whether the public part of a booking's brief
// (PANT-3324) reaches the conversation, how much of it, and whether the assistant may suggest work from it. One
// block per role (a receptionist), with an override per meeting (`meetings.research`). Raising any of them is a
// protected change (D41): only a person at the terminal makes it.
import { z } from 'zod';

/** When the brief reaches the conversation: never, only in a call the assistant runs without the operator, or always. */
export const RESEARCH_IN_CALLS = ['off', 'when_hosting', 'always'] as const;
export type ResearchInCalls = (typeof RESEARCH_IN_CALLS)[number];

/** `basic`: who they are and why they booked. `deep`: also their site and public pages, likely issues, ideas, questions. */
export const RESEARCH_DEPTHS = ['basic', 'deep'] as const;
export type ResearchDepth = (typeof RESEARCH_DEPTHS)[number];

export interface ResearchSettings {
  in_calls: ResearchInCalls;
  depth: ResearchDepth;
  /** Whether it may suggest work and steer towards a next step. */
  drive: boolean;
}

export const DEFAULT_RESEARCH: Readonly<ResearchSettings> = Object.freeze({
  in_calls: 'when_hosting',
  depth: 'basic',
  drive: false,
});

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

/** One meeting's override, as the operator set it; each field left out is the role's. */
export type ResearchOverride = Partial<ResearchSettings>;

/** The role's settings with one meeting's override on top. */
export function researchFor(role: ResearchSettings, override?: ResearchOverride): ResearchSettings {
  return { ...role, ...(override ?? {}) };
}

/**
 * Whether the brief reaches this call's conversation: `always`, or `when_hosting` with the operator not in it.
 * Only a call the assistant hosts asks; elsewhere nothing of the brief is read.
 */
export function researchInCall(settings: ResearchSettings, operatorAttends: boolean): boolean {
  if (settings.in_calls === 'always') return true;
  return settings.in_calls === 'when_hosting' && !operatorAttends;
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
