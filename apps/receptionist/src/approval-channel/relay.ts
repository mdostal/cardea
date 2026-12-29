// Carrying one Human Review request to the person and their answer back (D158, PANT-3808).
//
// Cardea only carries. Human Review decides what may be answered here and whether the proof is enough;
// the verifier (Portunus) checks the person. The relay is a small state machine outside any model:
//
//   offer → (each warning needs its own yes) → approve or reject → (a reason for a reject)
//         → read-back, and a second yes → challenge → code to the verifier only → answer → what was recorded
//
// - Only the owner's confirmed addresses are used, and a matching address or caller ID proves nothing: an
//   answer always needs a proof from the verifier.
// - The request's text is the app's data. It is shown inside quote marks and never read for instructions,
//   so nothing in it can approve, skip the check or reach anyone.
// - Unclear is not a yes. Three unclear answers in a row and the person gets the page link instead.
// - A broken-off conversation approves nothing: after every wait the relay checks it is still on.
// - The code is sealed the moment it arrives. `input` hands the caller back what the transcript may keep,
//   which while a code is awaited is a placeholder; no event or message holds it.
import { type ChoiceReading, isStop, readChoice, readYesNo } from './answer.js';
import type {
  Challenge,
  Choice,
  HumanReviewChannel,
  IssueOutcome,
  ProofVerifier,
  Refusal,
  WaitingRequest,
} from './contract.js';
import { SEALED_PLACEHOLDER, seal } from './sealed.js';

/** The conversation the relay speaks in: a Slack DM, a call, a text thread. */
export interface RelayChannel {
  /** Human Review's channel name, the one its settings allow (`slack`, `call`, `sms`). */
  readonly id: string;
  readonly kind: 'message' | 'live';
  /** The longest text this channel carries in one go; past it the person gets the link. */
  readonly maxCharacters: number;
  say(text: string): Promise<void>;
}

export interface RelayOptions {
  readonly humanReview: HumanReviewChannel;
  readonly verifier: ProofVerifier;
  readonly channel: RelayChannel;
  /** Where this conversation is: the DM's user, the number that called or was called. */
  readonly address: string;
  /** The owner's confirmed addresses and numbers (D124 and the operator's settings). */
  readonly confirmedAddresses: readonly string[];
  /** Who the owner is in Human Review's `people`. */
  readonly person: string;
  /** This conversation's id, for the verifier's session window. */
  readonly conversation: string;
  /** The verifier method the person answers with (`totp`, `hardware-code`, ...). */
  readonly method: string;
  /** D158 point 7: seconds a good check covers later answers in this conversation. 0, the default, is off. */
  readonly sessionSeconds?: number;
  readonly emit?: (event: RelayEvent) => void;
  readonly now?: () => number;
}

/** What the live view and the log see. Never a code, never a proof, never Human Review's own message. */
export type RelayEvent =
  | { readonly type: 'offered'; readonly requestId: string; readonly shown: 'full' | 'link' }
  | { readonly type: 'refused'; readonly requestId?: string; readonly why: RelayRefusal }
  | { readonly type: 'read-back'; readonly requestId: string; readonly choice: Choice }
  | { readonly type: 'proof'; readonly requestId: string; readonly ok: boolean; readonly method: string }
  | { readonly type: 'recorded'; readonly requestId: string; readonly choice: Choice; readonly state: string }
  | { readonly type: 'stopped' }
  | { readonly type: 'ended'; readonly requestId?: string; readonly sent: false };

export type RelayRefusal =
  | Refusal
  | 'address-not-confirmed'
  | 'person-not-listed'
  | 'busy'
  | 'ended'
  | 'too-unclear'
  | 'warning-declined'
  | 'verifier'
  | 'code-tries';

export type OfferResult = 'full' | 'link' | 'refused';

type Step =
  | { readonly at: 'idle' }
  | { readonly at: 'warning'; readonly index: number }
  | { readonly at: 'choice' }
  | { readonly at: 'reason' }
  | { readonly at: 'confirm' }
  | { readonly at: 'code'; readonly challenge: Challenge; tries: number }
  | { readonly at: 'busy' };

export const UNCLEAR_LIMIT = 3;
export const CODE_TRIES = 3;
const QUOTE = '│ ';

export class ApprovalRelay {
  readonly #o: RelayOptions;
  readonly #now: () => number;
  #step: Step = { at: 'idle' };
  #request: WaitingRequest | undefined;
  #acknowledged: string[] = [];
  #choice: Choice | undefined;
  #reason: string | undefined;
  #unclear = 0;
  #ended = false;
  #sessionUntil = 0;

  constructor(options: RelayOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
  }

  get ended(): boolean {
    return this.#ended;
  }

  get waitingForCode(): boolean {
    return this.#step.at === 'code';
  }

  /** Brings one waiting request to the person. Says nothing at all if this conversation may not carry it. */
  async offer(request: WaitingRequest): Promise<OfferResult> {
    if (this.#ended) return this.#refuse('ended', request.requestId);
    if (this.#step.at !== 'idle') return this.#refuse('busy', request.requestId);
    if (!this.#o.confirmedAddresses.includes(this.#o.address))
      return this.#refuse('address-not-confirmed', request.requestId);
    if (!request.people.includes(this.#o.person)) return this.#refuse('person-not-listed', request.requestId);
    if (request.proofs.length > 0 && !request.proofs.includes(this.#o.method)) {
      await this.#say(
        `Human Review has a request waiting for you (${oneLine(request.kind)}). It needs a kind of proof this ` +
          `channel cannot take, so answer it on its page: ${request.pageUrl}`,
      );
      this.#emit({ type: 'refused', requestId: request.requestId, why: 'proof-not-enough' });
      return 'link';
    }

    const full = framed(request);
    if (!request.fits || full.length > this.#o.channel.maxCharacters) {
      await this.#say(
        `Human Review has a request waiting for you (${oneLine(request.kind)}). It is too long to read here in full, so ` +
          `nothing can be answered here; read and answer it on its page: ${request.pageUrl}`,
      );
      this.#emit({ type: 'offered', requestId: request.requestId, shown: 'link' });
      return 'link';
    }

    this.#request = request;
    this.#acknowledged = [];
    this.#choice = undefined;
    this.#reason = undefined;
    this.#unclear = 0;
    await this.#say(full);
    if (this.#ended) return 'full';
    this.#emit({ type: 'offered', requestId: request.requestId, shown: 'full' });
    await this.#next(0);
    return 'full';
  }

  /**
   * One message or utterance from the person. Returns what the transcript, recording and summary may keep:
   * the text itself, or the placeholder when it was a code.
   */
  async input(text: string): Promise<{ readonly keep: string }> {
    if (this.#step.at === 'code' && !isStop(text)) {
      const code = seal(text);
      await this.#withCode(this.#step, code);
      return { keep: SEALED_PLACEHOLDER };
    }
    if (this.#ended || this.#step.at === 'idle' || this.#step.at === 'busy') return { keep: text };
    if (isStop(text)) {
      await this.#stop();
      return { keep: text };
    }

    const step = this.#step;
    switch (step.at) {
      case 'warning':
        await this.#onWarning(step.index, readYesNo(text));
        break;
      case 'choice':
        await this.#onChoice(readChoice(text));
        break;
      case 'reason':
        await this.#onReason(text);
        break;
      case 'confirm':
        await this.#onConfirm(readYesNo(text));
        break;
    }
    return { keep: text };
  }

  /** The chat closed or the call dropped. Whatever was under way is dropped and nothing is sent. */
  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    const requestId = this.#request?.requestId;
    this.#step = { at: 'idle' };
    this.#request = undefined;
    this.#emit(requestId ? { type: 'ended', requestId, sent: false } : { type: 'ended', sent: false });
  }

  async #next(fromWarning: number): Promise<void> {
    const request = this.#current();
    if (!request) return;
    if (fromWarning < request.mustAccept.length) {
      this.#step = { at: 'warning', index: fromWarning };
      await this.#say(
        `Before you answer, the warning "${oneLine(request.mustAccept[fromWarning] ?? '')}" in the text above needs its own yes. Do you accept it? Yes or no.`,
      );
      return;
    }
    this.#step = { at: 'choice' };
    await this.#say('Do you approve or reject it? Say approve or reject, or stop to halt all answers.');
  }

  async #onWarning(index: number, reading: ReturnType<typeof readYesNo>): Promise<void> {
    const request = this.#current();
    if (!request) return;
    if (reading === 'yes') {
      this.#unclear = 0;
      this.#acknowledged.push(request.mustAccept[index] ?? '');
      await this.#next(index + 1);
      return;
    }
    if (reading === 'no') {
      await this.#finish(
        'warning-declined',
        'Then I cannot take an answer here. Nothing was sent; it still waits for you.',
      );
      return;
    }
    await this.#unclearAgain('Please say yes or no to that warning.');
  }

  async #onChoice(reading: ChoiceReading): Promise<void> {
    if (reading.kind === 'unclear' || reading.kind === 'stop') {
      await this.#unclearAgain('I did not understand that as an answer. Say approve or reject.');
      return;
    }
    this.#unclear = 0;
    this.#choice = reading.kind;
    if (reading.kind === 'reject' && !reading.reason) {
      this.#step = { at: 'reason' };
      await this.#say('Human Review needs a reason for a reject. What is it?');
      return;
    }
    this.#reason = reading.kind === 'reject' ? reading.reason : undefined;
    await this.#readBack();
  }

  async #onReason(text: string): Promise<void> {
    const reason = text.trim();
    if (!reason) {
      await this.#unclearAgain('Please give the reason for the reject.');
      return;
    }
    this.#reason = reason;
    await this.#readBack();
  }

  async #readBack(): Promise<void> {
    const request = this.#current();
    if (!request || !this.#choice) return;
    this.#step = { at: 'confirm' };
    this.#emit({ type: 'read-back', requestId: request.requestId, choice: this.#choice });
    const what = this.#choice === 'approve' ? 'approve' : 'reject';
    const why = this.#reason ? `, because:\n${quote(this.#reason)}\n` : ' ';
    await this.#say(
      `I understood: you ${what} the request "${oneLine(request.kind)}" (${request.requestId})${why}Is that right? Say yes to send it, or no to change it.`,
    );
  }

  async #onConfirm(reading: ReturnType<typeof readYesNo>): Promise<void> {
    const request = this.#current();
    if (!request || !this.#choice) return;
    if (reading === 'no') {
      this.#unclear = 0;
      this.#choice = undefined;
      this.#reason = undefined;
      this.#step = { at: 'choice' };
      await this.#say('Then tell me again: approve or reject?');
      return;
    }
    if (reading !== 'yes') {
      await this.#unclearAgain('Please say yes to send it, or no to change it.');
      return;
    }

    this.#step = { at: 'busy' };
    const asked = await this.#o.humanReview.challenge(request.requestId, {
      requestHash: request.requestHash,
      person: this.#o.person,
      choice: this.#choice,
      ...(this.#reason ? { reason: this.#reason } : {}),
      acknowledged: [...this.#acknowledged],
      shown: { textHash: request.textHash, full: true },
    });
    if (this.#ended) return;
    if (!asked.ok) {
      await this.#finish(asked.refusal, refusalMessage(asked.refusal, request));
      return;
    }

    const sessions = this.#o.verifier.sessions;
    if (sessions && this.#sessionUntil > this.#now()) {
      const issued = await sessions.issue({
        payload: asked.value.payload,
        payloadHash: asked.value.payloadHash,
        conversation: this.#o.conversation,
      });
      if (this.#ended) return;
      if (issued.ok) {
        await this.#send(request, asked.value, issued);
        return;
      }
      this.#sessionUntil = 0;
    }

    this.#step = { at: 'code', challenge: asked.value, tries: 0 };
    await this.#say(
      this.#o.channel.kind === 'live'
        ? 'To prove it is you, key in your code on the phone keypad now.'
        : 'To prove it is you, send your code now. It goes only to the verifier.',
    );
  }

  async #withCode(step: Extract<Step, { at: 'code' }>, code: ReturnType<typeof seal>): Promise<void> {
    const request = this.#current();
    if (!request) return;
    this.#step = { at: 'busy' };
    const input = {
      payload: step.challenge.payload,
      payloadHash: step.challenge.payloadHash,
      answers: [{ method: this.#o.method, code }],
    };
    const seconds = this.#o.sessionSeconds ?? 0;
    const sessions = this.#o.verifier.sessions;
    const issued =
      seconds > 0 && sessions
        ? await sessions.open({ ...input, conversation: this.#o.conversation, seconds })
        : await this.#o.verifier.issue(input);
    if (this.#ended) return;
    this.#emit({ type: 'proof', requestId: request.requestId, ok: issued.ok, method: this.#o.method });
    if (!issued.ok) {
      const tries = step.tries + 1;
      if (tries >= CODE_TRIES) {
        await this.#finish(
          'code-tries',
          'That code was not accepted either. Nothing was sent; it still waits for you.',
        );
        return;
      }
      this.#step = { at: 'code', challenge: step.challenge, tries };
      await this.#say('That code was not accepted. Try again, or say stop.');
      return;
    }
    if (seconds > 0 && sessions) this.#sessionUntil = this.#now() + seconds * 1000;
    await this.#send(request, step.challenge, issued);
  }

  async #send(
    request: WaitingRequest,
    challenge: Challenge,
    issued: Extract<IssueOutcome, { ok: true }>,
  ): Promise<void> {
    const choice = this.#choice;
    if (!choice) return;
    this.#step = { at: 'busy' };
    const answered = await this.#o.humanReview.answer(request.requestId, {
      nonce: challenge.nonce,
      requestHash: request.requestHash,
      choice,
      proof: issued.value.proof,
    });
    if (this.#ended) return;
    if (!answered.ok) {
      await this.#finish(answered.refusal, refusalMessage(answered.refusal, request));
      return;
    }
    this.#emit({ type: 'recorded', requestId: request.requestId, choice, state: answered.value.state });
    const at = new Date(this.#now()).toISOString();
    await this.#say(
      `Recorded by Human Review: you ${choice === 'approve' ? 'approved' : 'rejected'} "${oneLine(request.kind)}" ` +
        `(${request.requestId}) by ${this.#o.channel.id}, proven by ${issued.value.method}, at ${at}.`,
    );
    this.#reset();
  }

  async #stop(): Promise<void> {
    this.#step = { at: 'busy' };
    const stopped = await this.#o.humanReview.stop();
    this.#emit({ type: 'stopped' });
    this.#reset();
    if (this.#ended) return;
    await this.#say(
      stopped.ok
        ? 'Stopped. Human Review takes no answers from any channel until it is started again.'
        : 'I could not reach Human Review to stop it. Nothing was sent from here.',
    );
  }

  async #unclearAgain(prompt: string): Promise<void> {
    const request = this.#current();
    if (!request) return;
    this.#unclear += 1;
    if (this.#unclear >= UNCLEAR_LIMIT) {
      await this.#finish(
        'too-unclear',
        `I still could not tell your answer, so nothing was sent. You can answer on its page: ${request.pageUrl}`,
      );
      return;
    }
    await this.#say(prompt);
  }

  async #finish(why: RelayRefusal, message: string): Promise<void> {
    const requestId = this.#request?.requestId;
    this.#emit(requestId ? { type: 'refused', requestId, why } : { type: 'refused', why });
    this.#reset();
    await this.#say(message);
  }

  #reset(): void {
    this.#step = { at: 'idle' };
    this.#request = undefined;
    this.#acknowledged = [];
    this.#choice = undefined;
    this.#reason = undefined;
    this.#unclear = 0;
  }

  #current(): WaitingRequest | undefined {
    return this.#ended ? undefined : this.#request;
  }

  #refuse(why: RelayRefusal, requestId: string): OfferResult {
    this.#emit({ type: 'refused', requestId, why });
    return 'refused';
  }

  async #say(text: string): Promise<void> {
    if (this.#ended) return;
    await this.#o.channel.say(text);
  }

  #emit(event: RelayEvent): void {
    this.#o.emit?.(event);
  }
}

/** The full text as the person gets it: Cardea's own words, then the app's text, every line quoted. */
export function framed(request: WaitingRequest): string {
  return (
    `Human Review asks for your answer on a request (${oneLine(request.kind)}, ${request.requestId}). ` +
    'This is the full text, exactly as the app wrote it:\n' +
    `${quote(request.text)}\n` +
    'End of the request.'
  );
}

function quote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `${QUOTE}${line}`)
    .join('\n');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** What the person hears for a refusal. Built from the code only: Human Review's own message is not trusted. */
export function refusalMessage(refusal: Refusal, request: WaitingRequest): string {
  switch (refusal) {
    case 'answered-elsewhere':
      return 'This request was already answered somewhere else. Nothing was sent from here.';
    case 'too-late':
    case 'changed':
    case 'hash-mismatch':
      return `This request changed or its time ran out, so nothing was recorded. Its page: ${request.pageUrl}`;
    case 'stopped':
      return 'Human Review is stopped and takes no answers. Nothing was recorded.';
    case 'blocked':
      return 'Answers from this channel are blocked for you after too many failed proofs. Nothing was recorded.';
    case 'proof-refused':
    case 'proof-not-enough':
      return `Human Review did not accept that proof for this request. Nothing was recorded. Its page: ${request.pageUrl}`;
    case 'unreachable':
      return 'I could not reach Human Review. Nothing was recorded.';
    default:
      return `Human Review did not take the answer here (${refusal}). Nothing was recorded. Its page: ${request.pageUrl}`;
  }
}
