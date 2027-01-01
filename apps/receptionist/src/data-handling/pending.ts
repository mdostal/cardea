import type { Store } from '../store/sqlite.js';

/** The `meta` row that holds the ids of a person, and the addresses they were named by, while their erase runs; gone when it is finished. */
export const ERASE_PENDING_KEY = 'erase_pending';

/** An erase that was asked for and stopped half way. */
export async function eraseUnfinished(store: Store): Promise<boolean> {
  return (await store.get('select 1 as found from meta where key = ?', [ERASE_PENDING_KEY])) !== undefined;
}

/** True when the call, and so the person, was erased or is being erased now. */
export async function isErased(store: Store, call: { id: string; contactId: string }): Promise<boolean> {
  if ((await store.get('select 1 as found from calls where id = ?', [call.id])) === undefined) return true;
  const pending = await store.get<{ value: string }>('select value from meta where key = ?', [ERASE_PENDING_KEY]);
  return pending?.value.includes(call.contactId) ?? false; // A contact id is a hash: part of no other text.
}
