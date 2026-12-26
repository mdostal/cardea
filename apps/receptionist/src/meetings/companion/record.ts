// The private stream has its own sequence. Reserve negative call_events keys so it shares
// transcript erasure atomically without joining the conversation or its replay cursor.
import type { ConversationEventBus } from '../../events/bus.js';
import type { CompanionEvent, UntrustedText } from '../../events/types.js';
import type { Store } from '../../store/sqlite.js';

export function collectCompanion(
  bus: ConversationEventBus,
  scopeId: string,
  meetingId: string,
  recording: () => boolean,
) {
  const events: CompanionEvent[] = [];
  const unsubscribe = bus.subscribeCompanion({ scopeId }, (event) => {
    if (event.meetingId === meetingId && recording()) events.push(event);
  });
  // Once the operator takes over, the seat hears stop requests outside the conversation.
  const stop = bus.subscribeMeetings({ scopeId }, (event) => {
    if (event.meetingId === meetingId && event.data.state === 'listening_stopped') unsubscribe();
  });
  return {
    close() {
      unsubscribe();
      stop();
    },
    events,
  };
}

export async function writeCompanion(tx: Store, callId: string, events: readonly CompanionEvent[]) {
  for (const event of events) {
    await tx.run(
      'insert into call_events (call_id, seq, at, type, data_json, untrusted_json) values (?, ?, ?, ?, ?, ?)',
      [
        callId,
        -event.seq,
        event.at,
        event.type,
        JSON.stringify(event.data),
        'untrusted' in event ? JSON.stringify(event.untrusted) : null,
      ],
    );
  }
}

export interface CompanionEntry {
  seq: number;
  at: string;
  state: string;
  note_id?: string;
  line_id?: string;
  kind?: string;
  via?: string;
  reason?: string;
  reply?: string;
  note?: string;
  line?: string;
}

export async function readCompanion(store: Store, callId: string): Promise<CompanionEntry[]> {
  const rows = await store.all<{ at: string; type: string; data_json: string; untrusted_json: string | null }>(
    "select at,type,data_json,untrusted_json from call_events where call_id = ? and seq < 0 and type glob 'companion.*' order by seq desc",
    [callId],
  );
  return rows.map(({ at, type, data_json, untrusted_json }, index) => {
    const data = JSON.parse(data_json);
    const words: Record<string, UntrustedText> = JSON.parse(untrusted_json ?? '{}');
    const state = type === 'companion.note' ? 'written' : (data.state ?? data.result ?? data.step);
    return {
      seq: index + 1,
      at,
      state,
      note_id: data.noteId,
      line_id: data.lineId,
      kind: data.kind,
      via: data.via,
      reason: data.reason,
      reply: data.reply,
      note: words.note?.text,
      line: words.line?.text,
    };
  });
}
