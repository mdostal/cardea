// What decides whether the research brief reaches a call it hosts (PANT-3342): the values of `research.*` and the
// rule itself, with nothing that reads or writes settings. Kept out of `settings/` so the conversation host, which
// must reach no settings module, can decide it; `settings/research.ts` holds the settings block.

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
