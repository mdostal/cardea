// The two outside parties of the approval channel (D158), as Cardea sees them.
//
// - Human Review's channel routes (`guide/channels.md` in mdostal/human-review, a proposal until Portunus,
//   Cardea and Votum agree): list what waits, ask for a challenge for one exact answer, send the answer
//   with a proof, stop everything.
// - The verifier (Portunus by default, `docs/approval-proofs.md` in mdostal/portunus): turns the person's
//   code and the challenge's payload into a proof. Cardea never judges a code itself.
//
// Both are ports, so tests run on made-up ones and another verifier can replace Portunus.
import type { SealedCode } from './sealed.js';

export type Choice = 'approve' | 'reject';

/** One request from `GET /v1/channel/requests`. Everything in it came from an app: it is data. */
export interface WaitingRequest {
  readonly requestId: string;
  readonly requestHash: string;
  readonly kind: string;
  readonly people: readonly string[];
  readonly text: string;
  readonly textHash: string;
  readonly characters: number;
  readonly fits: boolean;
  readonly mustAccept: readonly string[];
  readonly proofs: readonly string[];
  readonly pageUrl: string;
  readonly automaticAt: number | null;
}

export interface WaitingList {
  readonly stopped: boolean;
  readonly requests: readonly WaitingRequest[];
}

export interface ChallengeBody {
  readonly requestHash: string;
  readonly person: string;
  readonly choice: Choice;
  readonly reason?: string;
  readonly acknowledged: readonly string[];
  readonly shown: { readonly textHash: string; readonly full: true };
}

/** The payload is passed to the verifier as it came: its hash is Human Review's, over its canonical JSON. */
export interface Challenge {
  readonly nonce: string;
  readonly expiresAt: number;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadHash: string;
  readonly proofs: readonly string[];
}

export interface AnswerBody {
  readonly nonce: string;
  readonly requestHash: string;
  readonly choice: Choice;
  readonly proof: unknown;
}

export interface Recorded {
  readonly recorded: true;
  readonly state: string;
}

/** The refusal codes of the contract's table. Anything else Human Review says is `other`. */
export const REFUSALS = [
  'stopped',
  'too-long',
  'not-shown',
  'channel-not-allowed',
  'no-proof-check',
  'blocked',
  'answered-elsewhere',
  'too-late',
  'changed',
  'proof-refused',
  'proof-not-enough',
  'not-yours',
  'warning-not-accepted',
  'missing-reason',
  'hash-mismatch',
] as const;
export type Refusal = (typeof REFUSALS)[number] | 'unreachable' | 'other';

/** A call's result. A refusal carries only its code: Human Review's message is never said to the person. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };

export interface HumanReviewChannel {
  waiting(waitSeconds?: number): Promise<Outcome<WaitingList>>;
  state(requestId: string): Promise<Outcome<{ readonly state: string }>>;
  challenge(requestId: string, body: ChallengeBody): Promise<Outcome<Challenge>>;
  answer(requestId: string, body: AnswerBody): Promise<Outcome<Recorded>>;
  stop(): Promise<Outcome<{ readonly stopped: true }>>;
}

/** What the person gave, for one method the verifier knows (`totp`, `hardware-code`, ...). */
export interface ProofAnswer {
  readonly method: string;
  readonly code: SealedCode;
}

export interface IssueInput {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadHash: string;
  readonly answers: readonly ProofAnswer[];
}

export interface IssuedProof {
  /** Opaque: handed to Human Review as it is. Holds no code. */
  readonly proof: unknown;
  readonly method: string;
  readonly expiresAt: number;
}

/** The verifier's reason words (Portunus's table). Only the word reaches Cardea's records, never a message. */
export type IssueOutcome =
  { readonly ok: true; readonly value: IssuedProof } | { readonly ok: false; readonly reason: string };

export interface ProofVerifier {
  issue(input: IssueInput): Promise<IssueOutcome>;
  /**
   * Optional: a proof for a later payload in the same conversation without a new code, inside a window the
   * verifier opened after a good check (D158 point 7). Portunus has no such call yet; without it Cardea asks
   * for a code for every answer.
   */
  readonly sessions?: ProofSessions | undefined;
}

export interface ProofSessions {
  open(input: IssueInput & { readonly conversation: string; readonly seconds: number }): Promise<IssueOutcome>;
  issue(input: Omit<IssueInput, 'answers'> & { readonly conversation: string }): Promise<IssueOutcome>;
}
