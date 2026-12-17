// The domain lookup contract (PANT-2942, S13.7): when a sender's domain was registered. The first
// adapter reads RDAP (`adapters/domain-lookup/rdap.ts`); tests use a fake. A lookup that cannot
// answer says so with `failed`, and triage holds the message for the operator instead of guessing.

/** What a lookup found: the registration date, or why there is none. */
export type DomainAge =
  { kind: 'found'; registeredAt: string } | { kind: 'failed'; reason: 'unreachable' | 'not_found' | 'invalid_answer' };

export interface DomainLookup {
  readonly id: string;
  /** When `domain` (a registrable domain, lower case) was registered. Never throws. */
  registered(domain: string): Promise<DomainAge>;
}
