// A fake carrier relay client (s1-carrier-speech-runtime): scripts a caller
// over an in-memory `RelaySocket` and records what Cardea sent back. No
// network. Reused by s1-phone-twilio and s1-wizard-e2e. Fixtures use the
// fictional 555-01xx range only.
import type { RelaySocket } from '../../src/adapters/voice-runtime/carrier-speech/session.js';

/** One outbound message as the carrier would read it. */
export type Outbound =
  | { type: 'text'; token: string; last: boolean; interruptible?: boolean }
  | { type: 'end'; handoffData?: string }
  | { type: string; [key: string]: unknown };

export const FAKE_CALLER = '+15555550101';
export const FAKE_NUMBER = '+15555550100';

/** Lets every queued delivery and the turns it starts run. */
export async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** The caller's end of an in-memory relay connection; `socket` is the end the runtime gets. */
export class FakeRelayClient {
  readonly socket: RelaySocket;
  readonly sent: Outbound[] = [];
  closeCode: number | undefined;
  private open = true;
  private readonly messageHandlers: Array<(text: string) => void> = [];
  private readonly closeHandlers: Array<() => void> = [];

  constructor() {
    this.socket = {
      onMessage: (cb) => {
        this.messageHandlers.push(cb);
      },
      onClose: (cb) => {
        this.closeHandlers.push(cb);
      },
      send: (text) => {
        if (!this.open) throw new Error('the relay socket is closed');
        this.sent.push(JSON.parse(text) as Outbound);
      },
      close: (code) => {
        if (!this.open) return;
        this.closeCode = code;
        this.shut();
      },
      isOpen: () => this.open,
    };
  }

  /** Sends a raw frame, as the carrier would; delivered on a later microtask, like a socket. */
  raw(text: string): void {
    if (!this.open) return;
    queueMicrotask(() => {
      if (!this.open) return;
      for (const cb of this.messageHandlers) cb(text);
    });
  }

  private send(message: Record<string, unknown>): void {
    this.raw(JSON.stringify(message));
  }

  setup(customParameters: Record<string, string> = {}): void {
    this.send({
      type: 'setup',
      sessionId: 'VX00000000000000000000000000000001',
      accountSid: 'AC00000000000000000000000000000001',
      callSid: 'CA00000000000000000000000000000001',
      from: FAKE_CALLER,
      to: FAKE_NUMBER,
      direction: 'inbound',
      customParameters,
    });
  }

  say(text: string, opts: { last?: boolean; lang?: string } = {}): void {
    this.send({ type: 'prompt', voicePrompt: text, lang: opts.lang ?? 'en-US', last: opts.last ?? true });
  }

  press(digit: string): void {
    this.send({ type: 'dtmf', digit });
  }

  interrupt(heard: string, durationMs = 900): void {
    this.send({ type: 'interrupt', utteranceUntilInterrupt: heard, durationUntilInterruptMs: durationMs });
  }

  error(description: string): void {
    this.send({ type: 'error', description });
  }

  /** The caller hangs up: the carrier closes the socket. */
  hangUp(): void {
    if (!this.open) return;
    this.shut();
  }

  isOpen(): boolean {
    return this.open;
  }

  /** The `text` messages, in order. */
  texts(): Array<{ token: string; last: boolean }> {
    return this.sent.filter((m): m is Extract<Outbound, { type: 'text' }> => m.type === 'text') as Array<{
      token: string;
      last: boolean;
    }>;
  }

  /** Every spoken reply: the tokens of each talk cycle joined. */
  spoken(): string[] {
    const replies: string[] = [];
    let current = '';
    for (const message of this.texts()) {
      current += message.token;
      if (message.last) {
        replies.push(current);
        current = '';
      }
    }
    if (current) replies.push(current);
    return replies;
  }

  /** The parsed handoff data of the `end` message, if one was sent. */
  handoff(): Record<string, unknown> | undefined {
    const end = this.sent.find((m) => m.type === 'end') as { handoffData?: string } | undefined;
    return end?.handoffData === undefined ? undefined : (JSON.parse(end.handoffData) as Record<string, unknown>);
  }

  private shut(): void {
    this.open = false;
    for (const cb of this.closeHandlers) cb();
  }
}
