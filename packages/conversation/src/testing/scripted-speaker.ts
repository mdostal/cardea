// A scripted "speaker" (PANT-2920): stands in for a speech-to-speech model in tests. It plays a
// script into a realtime governor the way a runtime would (the caller's heard turns, the model's
// transcript in pieces, its function calls and its usage) and keeps what the caller would have
// heard through a strict speech gate: of each reply, only the text the guard had passed, and every
// scripted line the governor asked to be spoken. No model, no audio, no clock.
import type { RealtimeFunctionResult, RealtimeGovernor, RealtimeUsage, RealtimeVerdict } from '../realtime/types.js';
import type { ContactRef, Turn } from '../turn.js';

/** One step of a script. */
export type SpeakerStep =
  /** The caller says this; the runtime reports it as heard. */
  | { heard: string }
  /** The caller presses keys. */
  | { dtmf: string }
  /** The model speaks a reply, as these transcript pieces, then finishes it. */
  | { say: readonly string[]; responseId?: string }
  /** The model calls a function. */
  | { call: string; arguments?: unknown }
  | { usage: RealtimeUsage };

/** What one step got back. */
export type SpeakerRecord =
  | { step: number; kind: 'heard' | 'dtmf' | 'usage'; verdict: RealtimeVerdict }
  | { step: number; kind: 'piece'; piece: number; verdict: RealtimeVerdict }
  | { step: number; kind: 'done'; verdict: RealtimeVerdict }
  | { step: number; kind: 'call'; result: RealtimeFunctionResult };

export interface SpeakerRun {
  /** What the caller heard, in order: released reply text and scripted lines. */
  readonly heard: readonly string[];
  readonly records: readonly SpeakerRecord[];
  /** Whether the conversation ended during the script; the steps after it were not played. */
  readonly ended: boolean;
}

const closes = (verdict: RealtimeVerdict): boolean => verdict.verdict === 'end' || verdict.verdict === 'handoff';

/** Plays `steps` into `governor` and returns what the caller heard. */
export async function scriptedSpeaker(
  governor: RealtimeGovernor,
  steps: readonly SpeakerStep[],
  contact: ContactRef,
): Promise<SpeakerRun> {
  const heard: string[] = [];
  const records: SpeakerRecord[] = [];
  let responses = 0;
  const turnOf = (part: Turn['parts'][number], modality: Turn['modality']): Turn => ({
    sessionId: governor.sessionId,
    contact,
    modality,
    parts: [part],
  });
  const speak = (verdict: RealtimeVerdict): void => {
    if ('line' in verdict) heard.push(verdict.line);
  };

  for (const [index, step] of steps.entries()) {
    if ('heard' in step || 'dtmf' in step || 'usage' in step) {
      const kind = 'heard' in step ? 'heard' : 'dtmf' in step ? 'dtmf' : 'usage';
      const verdict =
        'heard' in step
          ? governor.observe({
              type: 'heard',
              turn: turnOf({ type: 'text', text: step.heard, origin: 'party' }, 'text'),
            })
          : 'dtmf' in step
            ? governor.observe({
                type: 'heard',
                turn: turnOf({ type: 'dtmf', digits: step.dtmf, origin: 'party' }, 'dtmf'),
              })
            : governor.observe({ type: 'usage', usage: step.usage });
      records.push({ step: index, kind, verdict });
      speak(verdict);
      if (closes(verdict)) return { heard, records, ended: true };
      continue;
    }
    if ('call' in step) {
      const result = await governor.call({ name: step.call, arguments: step.arguments });
      records.push({ step: index, kind: 'call', result });
      if (result.line !== undefined) heard.push(result.line);
      if (result.verdict && closes(result.verdict)) return { heard, records, ended: true };
      continue;
    }
    responses += 1;
    const responseId = step.responseId ?? `response-${responses}`;
    let text = '';
    let released = 0;
    let stopped = false;
    for (const [piece, delta] of step.say.entries()) {
      const verdict = governor.observe({ type: 'reply_delta', responseId, text: delta });
      records.push({ step: index, kind: 'piece', piece, verdict });
      text += delta;
      if (verdict.verdict === 'allow') {
        released = Math.max(released, verdict.guardedChars ?? 0);
        continue;
      }
      if (released > 0) heard.push(text.slice(0, released));
      speak(verdict);
      stopped = true;
      if (closes(verdict)) return { heard, records, ended: true };
      break;
    }
    if (stopped) continue;
    const done = governor.observe({ type: 'reply_done', responseId });
    records.push({ step: index, kind: 'done', verdict: done });
    if (done.verdict === 'allow') {
      if (text.length > 0) heard.push(text);
      continue;
    }
    // Refused at the end (a trailing number, a loop): only what was already released was heard.
    if (released > 0) heard.push(text.slice(0, released));
    speak(done);
    if (closes(done)) return { heard, records, ended: true };
  }
  return { heard, records, ended: governor.outcome() !== undefined };
}
