// The operator's questions to Cardea and its answers on the call screen (s24-ask-cardea), from the `screen.show`
// answer and the stream's `screen.ask` and `screen.answer` events. Pure: no React. The question and the answer are
// text kept apart from the data and only ever shown through `UntrustedText`; ids, states, line numbers and entry
// names come from the events' data.
import type { StreamEvent } from '../api/events';
import {
  type ScreenAskState,
  type ScreenShow,
  type Untrusted,
  type UntrustedText,
  untrustedAt,
} from '../api/operations';

type Shown = { data: ScreenShow; untrusted: Untrusted } | null;

export interface ScreenAsked {
  id: string;
  question: UntrustedText | undefined;
  state: ScreenAskState;
  answer: UntrustedText | undefined;
  lines: number[];
  entries: string[];
}

const STATES: readonly ScreenAskState[] = ['answered', 'not_found', 'failed'];
const askId = (value: unknown): string | undefined =>
  typeof value === 'string' && /^a[1-9][0-9]{0,3}$/.test(value) ? value : undefined;
const lines = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((n): n is number => Number.isSafeInteger(n) && n > 0) : [];
const entries = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string' && e.length <= 140) : [];

/** The questions, oldest first, each with its answer once it came; `thinking` until then. */
export function asksOf(events: readonly StreamEvent[], meetingId: string, shown: Shown): ScreenAsked[] {
  const asks = new Map<string, ScreenAsked>();
  (shown?.data.asks ?? []).forEach((ask, index) => {
    asks.set(ask.id, {
      id: ask.id,
      question: shown ? untrustedAt(shown.untrusted, `asks[${index}].question`) : undefined,
      state: ask.state,
      answer: shown ? untrustedAt(shown.untrusted, `asks[${index}].answer`) : undefined,
      lines: ask.lines,
      entries: ask.entries,
    });
  });
  for (const event of events) {
    if (event.meetingId !== meetingId) continue;
    const id = askId(event.data.askId);
    if (id === undefined) continue;
    const was = asks.get(id);
    if (event.type === 'screen.ask') {
      if (was !== undefined) continue;
      asks.set(id, {
        id,
        question: untrustedAt(event.untrusted, 'text'),
        state: 'thinking',
        answer: undefined,
        lines: [],
        entries: [],
      });
    } else if (event.type === 'screen.answer') {
      const state = STATES.find((s) => s === event.data.state);
      if (state === undefined) continue;
      asks.set(id, {
        id,
        question: was?.question,
        state,
        answer: untrustedAt(event.untrusted, 'text'),
        lines: lines(event.data.lines),
        entries: entries(event.data.entries),
      });
    }
  }
  return [...asks.values()];
}

const ENTRY_KINDS: Record<string, string> = { b: 'brief', n: 'note', o: 'your note', k: 'knowledge', p: 'point' };

/** "brief 1", "your note", "knowledge": where an answer came from besides the call's lines. */
export function entriesText(names: readonly string[]): string {
  const said = names.map((name) => {
    const brief = /^b([0-9]+)$/.exec(name);
    if (brief) return `brief ${brief[1]}`;
    return ENTRY_KINDS[name.split(':')[0] ?? ''] ?? 'an entry';
  });
  return [...new Set(said)].join(', ');
}
