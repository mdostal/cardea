// A fake LiveKit worker job (s1-livekit-runtime): plays the worker's side of
// the voice link in memory and records what Cardea asked it to say, and a
// fake room service. No LiveKit, no network. Test-only.
import type { CardeaLink, CardeaMessage, WorkerMessage } from '../../src/adapters/voice-runtime/livekit/link.js';
import type { RoomControl } from '../../src/adapters/voice-runtime/livekit/runtime.js';

/** The worker's end of an in-memory link; `link` is the end the runtime gets. */
export class FakeVoiceWorker {
  readonly link: CardeaLink;
  readonly received: CardeaMessage[] = [];
  private open = true;
  private nextTurn = 1;
  private readonly messageHandlers: Array<(message: WorkerMessage) => void> = [];
  private readonly closeHandlers: Array<() => void> = [];

  constructor() {
    this.link = {
      onMessage: (cb) => {
        this.messageHandlers.push(cb);
      },
      onClose: (cb) => {
        this.closeHandlers.push(cb);
      },
      send: (message) => {
        if (!this.open) throw new Error('the voice link is closed');
        this.received.push(message);
        // The real worker leaves once it has spoken its last line.
        if (message.t === 'hangup') queueMicrotask(() => this.leave());
      },
      close: () => this.leave(),
      isOpen: () => this.open,
    };
  }

  /** Sends a message as the worker would; delivered on a later microtask, like a socket. */
  send(message: WorkerMessage): void {
    if (!this.open) return;
    queueMicrotask(() => {
      if (!this.open) return;
      for (const cb of this.messageHandlers) cb(message);
    });
  }

  /** The caller finished speaking `text`; the speech-to-text plugin's final transcript. */
  say(text: string): void {
    this.send({ t: 'turn', id: this.nextTurn++, text });
  }

  /** The caller talked over the agent after hearing `heard`. */
  interrupt(heard: string): void {
    this.send({ t: 'interrupted', heard });
  }

  /** The receptionist (`agent`) or the caller started (`on`) or stopped speaking, as the worker hears it. */
  speaking(who: 'agent' | 'caller', on: boolean): void {
    this.send({ t: 'speaking', who, on });
  }

  /** The caller left the room or closed the page. */
  hangUp(): void {
    this.leave();
  }

  /** Every line the caller heard: reply chunks and lines said unprompted, in order. */
  spoken(): string[] {
    return this.received.flatMap((m) => (m.t === 'chunk' || m.t === 'say' ? [m.text] : []));
  }

  isOpen(): boolean {
    return this.open;
  }

  private leave(): void {
    if (!this.open) return;
    this.open = false;
    for (const cb of this.closeHandlers) cb();
  }
}

/** A room service that records deletions; `hang` makes every deletion hang forever. */
export function fakeRoomService(opts: { hang?: boolean } = {}): RoomControl & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    deleteRoom(room) {
      deleted.push(room);
      return opts.hang ? new Promise<void>(() => {}) : Promise.resolve();
    },
  };
}
