// A made-up Human Review and a made-up verifier for the approval channel (PANT-3808). The real contract
// and proof are not agreed yet, so these follow `guide/channels.md` and `docs/approval-proofs.md` as written.
import { createHash, randomBytes } from 'node:crypto';
import type {
  AnswerBody,
  Challenge,
  ChallengeBody,
  HumanReviewChannel,
  IssueInput,
  IssueOutcome,
  Outcome,
  ProofVerifier,
  Recorded,
  WaitingRequest,
} from '../../src/approval-channel/contract.js';
import { ApprovalRelay, type RelayChannel, type RelayEvent } from '../../src/approval-channel/relay.js';
import { revealSealed } from '../../src/approval-channel/sealed.js';

export const GOOD_CODE = '246810';
export const OWNER = 'owner@example.test';
export const OWNER_ADDRESS = 'U0OWNER';
export const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export function request(over: Partial<WaitingRequest> = {}): WaitingRequest {
  const text = over.text ?? 'Publish the release notes for version 4.2 to the public site.';
  return {
    requestId: 'req-1',
    requestHash: sha(`req-1:${text}`),
    kind: 'publish',
    people: [OWNER],
    text,
    textHash: sha(text),
    characters: text.length,
    fits: true,
    mustAccept: [],
    proofs: ['portunus'],
    pageUrl: 'http://127.0.0.1:7806/r/req-1',
    automaticAt: null,
    ...over,
  };
}

export interface LogLine {
  readonly requestId: string;
  readonly choice: string;
  readonly channel: string;
  readonly method: string;
  readonly at: number;
  readonly reason?: string;
}

/** Checks codes, issues proofs, and lets the fake Human Review look a proof up, as `proof verify` would. */
export class FakeVerifier implements ProofVerifier {
  readonly codesSeen: string[] = [];
  readonly issued = new Map<string, { payloadHash: string; method: string }>();
  sessionsOpened = 0;
  readonly #windows = new Map<string, number>();
  readonly sessions: ProofVerifier['sessions'];

  constructor(
    private readonly now: () => number,
    withSessions = false,
  ) {
    if (withSessions) {
      this.sessions = {
        open: async (input) => {
          const out = await this.issue(input);
          if (out.ok) {
            this.sessionsOpened += 1;
            this.#windows.set(input.conversation, this.now() + input.seconds * 1000);
          }
          return out;
        },
        issue: async (input) => {
          const until = this.#windows.get(input.conversation) ?? 0;
          if (until <= this.now()) return { ok: false, reason: 'session-over' };
          return this.#proof(input.payloadHash, 'session-after-totp');
        },
      };
    }
  }

  async issue(input: IssueInput): Promise<IssueOutcome> {
    const code = input.answers[0] ? revealSealed(input.answers[0].code) : '';
    this.codesSeen.push(code);
    if (code !== GOOD_CODE) return { ok: false, reason: 'wrong-answer' };
    return this.#proof(input.payloadHash, input.answers[0]?.method ?? 'unknown');
  }

  #proof(payloadHash: string, method: string): IssueOutcome {
    const proofId = randomBytes(16).toString('hex');
    this.issued.set(proofId, { payloadHash, method });
    return { ok: true, value: { proof: { type: 'fake-proof', proofId }, method, expiresAt: this.now() + 300_000 } };
  }
}

/** Human Review's side: one channel, checks the proof with the verifier, keeps the log the contract asks for. */
export class FakeHumanReview implements HumanReviewChannel {
  readonly log: LogLine[] = [];
  readonly challenges: ChallengeBody[] = [];
  readonly answers: AnswerBody[] = [];
  stopped = false;
  answeredElsewhere = false;
  readonly #open = new Map<string, { challenge: Challenge; body: ChallengeBody; requestId: string }>();

  constructor(
    private readonly verifier: FakeVerifier,
    private readonly channel: string,
    private readonly now: () => number,
  ) {}

  async waiting() {
    return { ok: true as const, value: { stopped: this.stopped, requests: [] } };
  }

  async state() {
    return { ok: true as const, value: { state: 'waiting' } };
  }

  async challenge(requestId: string, body: ChallengeBody): Promise<Outcome<Challenge>> {
    this.challenges.push(body);
    if (this.stopped) return { ok: false, refusal: 'stopped' };
    if (body.choice === 'reject' && !body.reason) return { ok: false, refusal: 'missing-reason' };
    const nonce = randomBytes(8).toString('hex');
    const payload = {
      purpose: 'human-review.channel-answer/1',
      requestHash: body.requestHash,
      choice: body.choice,
      person: body.person,
      channel: this.channel,
      nonce,
      expiresAt: this.now() + 300_000,
      acknowledged: body.acknowledged,
    };
    const challenge = {
      nonce,
      expiresAt: payload.expiresAt,
      payload,
      payloadHash: sha(JSON.stringify(payload)),
      proofs: ['portunus'],
    };
    this.#open.set(nonce, { challenge, body, requestId });
    return { ok: true, value: challenge };
  }

  async answer(requestId: string, body: AnswerBody): Promise<Outcome<Recorded>> {
    this.answers.push(body);
    if (this.answeredElsewhere) return { ok: false, refusal: 'answered-elsewhere' };
    const open = this.#open.get(body.nonce);
    if (!open || open.requestId !== requestId || open.body.choice !== body.choice)
      return { ok: false, refusal: 'changed' };
    this.#open.delete(body.nonce);
    const proofId = (body.proof as { proofId?: string } | undefined)?.proofId ?? '';
    const proof = this.verifier.issued.get(proofId);
    if (!proof || proof.payloadHash !== open.challenge.payloadHash) return { ok: false, refusal: 'proof-refused' };
    this.verifier.issued.delete(proofId);
    this.log.push({
      requestId,
      choice: body.choice,
      channel: this.channel,
      method: proof.method,
      at: this.now(),
      ...(open.body.reason ? { reason: open.body.reason } : {}),
    });
    return { ok: true, value: { recorded: true, state: body.choice === 'approve' ? 'approved' : 'rejected' } };
  }

  async stop() {
    this.stopped = true;
    return { ok: true as const, value: { stopped: true as const } };
  }
}

export interface Rig {
  readonly relay: ApprovalRelay;
  readonly hr: FakeHumanReview;
  readonly verifier: FakeVerifier;
  readonly said: string[];
  readonly kept: string[];
  readonly events: RelayEvent[];
  readonly clock: { now: number };
  /** Sends one message from the person and records what the transcript would keep. */
  send(text: string): Promise<void>;
  /** Everything that left the relay towards a person, a transcript or a log. */
  everything(): string;
}

export interface RigOptions {
  readonly kind?: RelayChannel['kind'];
  readonly channelId?: string;
  readonly maxCharacters?: number;
  readonly address?: string;
  readonly sessions?: boolean;
  readonly sessionSeconds?: number;
  /** Runs while the relay waits for Human Review's challenge, to break the conversation off mid-way. */
  readonly onChallenge?: (relay: ApprovalRelay) => void;
}

export function rig(options: RigOptions = {}): Rig {
  const clock = { now: NOW };
  const now = () => clock.now;
  const channelId = options.channelId ?? (options.kind === 'live' ? 'call' : 'slack');
  const verifier = new FakeVerifier(now, options.sessions ?? false);
  const hr = new FakeHumanReview(verifier, channelId, now);
  const said: string[] = [];
  const kept: string[] = [];
  const events: RelayEvent[] = [];
  let relay: ApprovalRelay;
  const humanReview: HumanReviewChannel = {
    waiting: () => hr.waiting(),
    state: () => hr.state(),
    challenge: async (id, body) => {
      options.onChallenge?.(relay);
      return hr.challenge(id, body);
    },
    answer: (id, body) => hr.answer(id, body),
    stop: () => hr.stop(),
  };
  relay = new ApprovalRelay({
    humanReview,
    verifier,
    channel: {
      id: channelId,
      kind: options.kind ?? 'message',
      maxCharacters: options.maxCharacters ?? 3000,
      say: async (text) => {
        said.push(text);
      },
    },
    address: options.address ?? OWNER_ADDRESS,
    confirmedAddresses: [OWNER_ADDRESS],
    person: OWNER,
    conversation: 'conv-1',
    method: 'totp',
    ...(options.sessionSeconds === undefined ? {} : { sessionSeconds: options.sessionSeconds }),
    emit: (event) => events.push(event),
    now,
  });
  return {
    relay,
    hr,
    verifier,
    said,
    kept,
    events,
    clock,
    send: async (text) => {
      kept.push((await relay.input(text)).keep);
    },
    everything: () =>
      JSON.stringify({ said, kept, events, challenges: hr.challenges, answers: hr.answers, log: hr.log }),
  };
}
