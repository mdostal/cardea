// The conversations and tasks of the peers of one receptionist (channels plan 4.6). A context is one
// conversation; a task is one message of it and its answer. Both are kept in memory, by peer, up to a
// number, oldest dropped first: a peer's ids lead only to what that peer made, and an id it did not
// make is as unknown as one nobody made.
import { randomUUID } from 'node:crypto';

/** How many tasks and how many contexts are kept for one peer. */
export const KEPT_PER_PEER = 200;
/** How many lines nobody asked for are kept for a context until the peer asks again. */
export const KEPT_LINES = 10;

export type TaskPhase = 'working' | 'completed' | 'rejected' | 'canceled';

export interface PeerTask {
  readonly id: string;
  readonly contextId: string;
  readonly peerId: string;
  phase: TaskPhase;
  /** The lines that answer it, in order; for a rejected task, the fixed line that says why. */
  readonly lines: string[];
  /** When its phase last changed. */
  at: number;
  /** Resolves once it is no longer working. */
  readonly settled: Promise<void>;
}

interface Held extends PeerTask {
  settle(): void;
}

interface Context {
  readonly peerId: string;
  readonly id: string;
  /** Lines of the operator, or a closing line, that came while the peer was asking nothing. */
  readonly unasked: string[];
}

interface Peer {
  readonly tasks: Map<string, Held>;
  readonly contexts: Map<string, Context>;
  /** The task a message id of the peer's made, so a request sent again is not a second message. */
  readonly sent: Map<string, string>;
}

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value);
  if (map.size > KEPT_PER_PEER) map.delete(map.keys().next().value as string);
}

/** The id the text runner knows a conversation by. Peer ids hold no colon. */
export const threadIdOf = (peerId: string, contextId: string): string => `${peerId}:${contextId}`;

export class PeerTasks {
  readonly #peers = new Map<string, Peer>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  #peer(peerId: string): Peer {
    let peer = this.#peers.get(peerId);
    if (peer === undefined) {
      peer = { tasks: new Map(), contexts: new Map(), sent: new Map() };
      this.#peers.set(peerId, peer);
    }
    return peer;
  }

  /** The peer and the context a thread id names; either may have been dropped since. */
  #thread(threadId: string): { peer: Peer | undefined; contextId: string; context: Context | undefined } {
    const at = threadId.indexOf(':');
    const peer = this.#peers.get(threadId.slice(0, at));
    const contextId = threadId.slice(at + 1);
    return { peer, contextId, context: peer?.contexts.get(contextId) };
  }

  /**
   * A task for one message. `contextId` is what the peer sent: its own open context goes on, anything
   * else starts a new one. `known` is the task this message already made, when the peer sent it before.
   */
  open(peerId: string, sent: { contextId: string; messageId: string }): { task: PeerTask; known: boolean } {
    const peer = this.#peer(peerId);
    const before = peer.sent.get(sent.messageId);
    const again = before === undefined ? undefined : peer.tasks.get(before);
    if (again !== undefined) return { task: again, known: true };

    let context = peer.contexts.get(sent.contextId);
    if (context === undefined) {
      context = { peerId, id: randomUUID(), unasked: [] };
      keep(peer.contexts, context.id, context);
    }
    let settle = () => {};
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const task: Held = {
      id: randomUUID(),
      contextId: context.id,
      peerId,
      phase: 'working',
      lines: [],
      at: this.#now(),
      settled,
      settle,
    };
    keep(peer.tasks, task.id, task);
    if (sent.messageId !== '') keep(peer.sent, sent.messageId, task.id);
    return { task, known: false };
  }

  /** A peer's own task. */
  find(peerId: string, taskId: string): PeerTask | undefined {
    return this.#peers.get(peerId)?.tasks.get(taskId);
  }

  /** One line for a conversation: into the task it answers, or kept until the peer asks again. */
  line(threadId: string, text: string, taskId?: string): void {
    const { peer, contextId, context } = this.#thread(threadId);
    const task =
      taskId !== undefined
        ? peer?.tasks.get(taskId)
        : [...(peer?.tasks.values() ?? [])].find((t) => t.contextId === contextId && t.phase === 'working');
    if (task !== undefined) {
      if (task.phase === 'working') task.lines.push(text);
      return;
    }
    if (context === undefined) throw new Error('that agent conversation is no longer kept');
    if (taskId !== undefined) return;
    context.unasked.push(text);
    if (context.unasked.length > KEPT_LINES) context.unasked.shift();
  }

  /** The lines kept for a conversation until its peer asks again. */
  unasked(threadId: string): readonly string[] {
    return this.#thread(threadId).context?.unasked ?? [];
  }

  /** The runner is finished with a message; `refused` is the fixed line that says why it got no turn. */
  finish(threadId: string, taskId: string, refused?: string): void {
    const { peer, context } = this.#thread(threadId);
    const task = peer?.tasks.get(taskId);
    if (task === undefined || task.phase !== 'working') return;
    if (refused === undefined) {
      task.lines.unshift(...(context?.unasked.splice(0) ?? []));
      this.#end(task, 'completed');
    } else {
      task.lines.splice(0, task.lines.length, refused);
      this.#end(task, 'rejected');
    }
  }

  /** Ends every working task of a conversation: the peer left it. */
  cancel(task: PeerTask): void {
    for (const held of this.#peer(task.peerId).tasks.values()) {
      if (held.contextId !== task.contextId || held.phase !== 'working') continue;
      held.lines.length = 0;
      this.#end(held, 'canceled');
    }
  }

  /** Rejects whatever is still working: the channel is closing. */
  close(line: string): void {
    for (const peer of this.#peers.values()) {
      for (const task of peer.tasks.values()) {
        if (task.phase !== 'working') continue;
        task.lines.splice(0, task.lines.length, line);
        this.#end(task, 'rejected');
      }
    }
  }

  #end(task: Held, phase: TaskPhase): void {
    task.phase = phase;
    task.at = this.#now();
    task.settle();
  }
}
