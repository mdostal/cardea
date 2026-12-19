// Only the Plivo adapter invokes this, after signature verification. Match the carrier's
// request first, then bind keypad and asynchronous machine events to the answered leg.
import type { Store } from '../store/sqlite.js';
import type { DispatchEngine } from './service.js';
import { getDispatch, itemByThread, updateItem } from './store.js';
import { DEFAULT_CONNECTION, fillWording } from './types.js';

export interface CallEvent {
  request: string;
  leg: string;
  to: string;
  kind: 'answer' | 'machine' | 'digits' | 'end';
  digit: string;
}

export async function onCall(engine: DispatchEngine, store: Store, event: CallEvent): Promise<string | undefined> {
  const connection = DEFAULT_CONNECTION.call;
  if (!event.leg) return;
  const answering = event.kind === 'answer';
  const key = answering ? event.request : 'leg:' + event.leg;
  if (!key) return;
  const answered = await itemByThread(store, connection, key);
  // An unanswered leg can hang up before an answer callback has bound its CallUUID.
  const item =
    answered ??
    (event.kind === 'end' && event.request ? await itemByThread(store, connection, event.request) : undefined);
  if (!item || item.state !== 'sent' || item.address !== event.to) return;
  const dispatch = await getDispatch(store, item.dispatchId);
  if (!dispatch || dispatch.channel !== 'call') return;
  if (answering) {
    if (dispatch.cancelledAt) return;
    const result = await store.run("UPDATE dispatch_items SET thread=? WHERE id=? AND thread=? AND state='sent'", [
      'leg:' + event.leg,
      item.id,
      key,
    ]);
    if (result.changes) return fillWording(dispatch.wording, item.name ?? undefined);
    return;
  }
  if (event.kind === 'end' && answered) await engine.record(item.id, 'connected');
  if (event.kind === 'machine') await engine.record(item.id, 'voicemail');
  if (event.kind === 'digits') {
    if (!['1', '2', '9'].includes(event.digit)) return;
    await engine.record(item.id, 'connected');
    if (event.digit === '2') await engine.record(item.id, 'booked');
    if (event.digit === '9') await engine.record(item.id, 'opted_out');
  }
  await updateItem(store, item.id, { state: 'closed' }, new Date());
}
