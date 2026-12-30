// A stored call's transcript as the stream's spoken events, so the shared `Transcript` draws it on the call page
// and on a meeting's page alike (PANT-3659). Every line stays under `untrusted`.
import type { StreamEvent } from '../api/events';
import { type CallRecord, type Untrusted, untrustedAt } from '../api/operations';

/** The stored turns as the stream's spoken events, so the shared `Transcript` draws them. */
export function turnEvents(call: CallRecord, untrusted: Untrusted): StreamEvent[] {
  return (call.transcript ?? []).flatMap((turn, i) => {
    const text = untrustedAt(untrusted, `call.transcript[${i}].text`);
    if (!text) return [];
    return [
      {
        seq: turn.idx,
        type: turn.role === 'party' ? 'turn.heard' : 'reply.spoken',
        sessionId: call.id,
        at: '',
        data: {
          ...(turn.role === 'party' ? {} : { by: turn.role === 'operator' ? 'operator' : 'receptionist' }),
          ...(typeof turn.at_ms === 'number' ? { atMs: turn.at_ms } : {}),
          ...(turn.source === undefined ? {} : { from: turn.source }),
        },
        untrusted: { text: { ...text, source: turn.role } },
      },
    ];
  });
}
