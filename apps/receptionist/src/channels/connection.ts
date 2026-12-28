// One channel connection (PANT-2937): an adapter, and an account label for another account of it.
import { z } from 'zod';

/**
 * An account label (PANT-2937): a second account on the same adapter, such as a second Gmail inbox.
 * Lower case letters and digits, single underscores between; it becomes part of the connection key
 * and, upper cased, the suffix of that connection's own secret names, so it never holds `__`.
 */
export const ACCOUNT_LABEL = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const ACCOUNT_LABEL_MAX = 24;
export const accountLabel = z
  .string()
  .max(ACCOUNT_LABEL_MAX, `an account label is at most ${ACCOUNT_LABEL_MAX} characters`)
  .regex(ACCOUNT_LABEL, 'an account label is lower case letters and digits, with single _ between (work, sales_2)');

/**
 * The key of one connection (PANT-2937): the adapter id for its default account, `<adapter>:<account>`
 * for another. Sessions, events, held replies and thread owners name the connection by it.
 */
export function connectionKey(entry: { id: string; account?: string | undefined }): string {
  return entry.account === undefined ? entry.id : `${entry.id}:${entry.account}`;
}

/** The adapter id and account of a connection key; the account is absent for the default one. */
export function parseConnectionKey(key: string): { id: string; account?: string } {
  const at = key.indexOf(':');
  return at === -1 ? { id: key } : { id: key.slice(0, at), account: key.slice(at + 1) };
}
