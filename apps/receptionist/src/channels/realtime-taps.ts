// Listening in on a realtime governor (PANT-2921): what the transcript and the live view keep of a
// speech-to-speech conversation. A turn-loop conversation is followed through its handler; a
// realtime one never calls its handler, so the same lines are taken from what the runtime reports to
// the governor and what the governor answers. The wrapper changes no answer and holds no rule; it can have one fixed line said (`due`).
import type {
  RealtimeFunctionCall,
  RealtimeFunctionResult,
  RealtimeGovernor,
  RealtimeInput,
  RealtimeVerdict,
  Turn,
} from '@cardea/conversation';

export interface RealtimeTap {
  /** The caller's turn as Live heard it: untrusted text. */
  heard?(turn: Turn): void;
  /** A line the caller heard: a finished reply, what was heard of an interrupted one, or a fixed line. */
  spoke?(text: string, by: 'model' | 'fixed'): void;
  /** A fixed line to say now, in front of the governor's own quiet line; undefined when there is none. */
  due?(): string | undefined;
}

const textOf = (turn: Turn): string =>
  turn.parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join(' ');

/** The governor with `tap` told of every heard turn and every line the caller heard. */
export function tapRealtime(governor: RealtimeGovernor, tap: RealtimeTap): RealtimeGovernor {
  const replies = new Map<string, string>();
  const safely = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // A tap never changes a call.
    }
  };
  const answered = (verdict: RealtimeVerdict): RealtimeVerdict => {
    if ('line' in verdict) safely(() => tap.spoke?.(verdict.line, 'fixed'));
    return verdict;
  };
  return Object.freeze({
    get sessionId() {
      return governor.sessionId;
    },
    get signal() {
      return governor.signal;
    },
    get functions() {
      return governor.functions;
    },
    observe(input: RealtimeInput): RealtimeVerdict {
      const verdict = governor.observe(input);
      switch (input.type) {
        case 'heard':
          if (verdict.verdict !== 'drop') safely(() => tap.heard?.(input.turn));
          break;
        case 'reply_delta':
          if (verdict.verdict === 'allow')
            replies.set(input.responseId, (replies.get(input.responseId) ?? '') + input.text);
          else replies.delete(input.responseId);
          break;
        case 'reply_done': {
          const text = replies.get(input.responseId)?.trim();
          replies.delete(input.responseId);
          if (verdict.verdict === 'allow' && text) safely(() => tap.spoke?.(text, 'model'));
          break;
        }
        case 'interrupted':
          replies.delete(input.responseId);
          if (input.heardText.trim() !== '') safely(() => tap.spoke?.(input.heardText.trim(), 'model'));
          break;
        case 'said':
          if (verdict.verdict === 'allow') safely(() => tap.spoke?.(input.line, 'fixed'));
          break;
        default:
          break;
      }
      return answered(verdict);
    },
    async call(call: RealtimeFunctionCall): Promise<RealtimeFunctionResult> {
      const result = await governor.call(call);
      if (result.line !== undefined) {
        const line = result.line;
        safely(() => tap.spoke?.(line, 'fixed'));
      }
      return result;
    },
    tick() {
      const verdict = governor.tick();
      return verdict === undefined ? undefined : answered(verdict);
    },
    quietLine() {
      let line: string | undefined;
      safely(() => {
        line = tap.due?.();
      });
      line ??= governor.quietLine();
      const said = line;
      if (said !== undefined) safely(() => tap.spoke?.(said, 'fixed'));
      return said;
    },
    hold: (held: boolean) => governor.hold(held),
    outcome: () => governor.outcome(),
    state: () => governor.state(),
    end: (cause: Parameters<RealtimeGovernor['end']>[0]) => governor.end(cause),
    notice: () => governor.notice(),
  });
}

export { textOf as realtimeTurnText };
