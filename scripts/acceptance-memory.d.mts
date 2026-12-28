// Types for the test that reads the acceptance run (scripts/acceptance-memory.mjs).
export declare const MODULES: Readonly<Record<string, string>>;
export declare const PLANTED: Readonly<Record<string, string>>;
export declare const OWN_ACCOUNT: string;
export declare const PUBLIC_ANSWER: string;

/** One conversation of the run: what its model was given, call by call, and what its caller heard. */
export interface AcceptanceConversation {
  name: string;
  slug: string;
  phone: string;
  assurance: 'claimed' | 'carrier_attested' | 'verified';
  lines: string[];
  given: { isTurn: boolean; rules: string; context: { origin: string; text: string }[]; history: string[] }[];
  said: string[];
}

export declare function useLimits(limits: object): void;
export declare function runAcceptance(opts: {
  modules: Record<string, unknown>;
  scratch: string;
  memoryMcp?: unknown;
}): Promise<{
  lines: { title: string; ok: boolean; evidence: string; ms: number }[];
  conversations: AcceptanceConversation[];
}>;
