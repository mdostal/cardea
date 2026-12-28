// The secrets of one connection (PANT-2937). An adapter's first (default) account keeps the secret
// names its descriptor declares, so an install that connected before accounts existed changes
// nothing. Another account of the same adapter stores each secret under `<NAME>_<ACCOUNT>`, in the
// same receptionist namespace, and its adapter still asks for `<NAME>`: the scope it is given maps
// the name, so one account's grant is never read for another and the adapter code knows nothing of it.
import type { AdapterDescriptor, Scope, Secret } from '@cardea/conversation';

/** The stored name of `name` for `account`: `GMAIL_GRANT` and `work` give `GMAIL_GRANT_WORK`. */
export const accountSecretName = (name: string, account: string | undefined): string =>
  account === undefined ? name : `${name}_${account.toUpperCase()}`;

/** The descriptor whose secret names are the account's own; itself for the default account. */
export function accountDescriptor(
  adapter: AdapterDescriptor<string>,
  account: string | undefined,
): AdapterDescriptor<string> {
  if (account === undefined) return adapter;
  return {
    ...adapter,
    secrets: (adapter.secrets ?? []).map((spec) => ({ ...spec, name: accountSecretName(spec.name, account) })),
  };
}

/** A scope whose secrets answer to the adapter's own names with the account's values. */
export function accountScope(scope: Scope, account: string | undefined): Scope {
  if (account === undefined) return scope;
  const { secrets } = scope;
  return {
    ...scope,
    secrets: {
      get: (name: string) => secrets.get(accountSecretName(name, account)),
      set: (name: string, value: Secret) => secrets.set(accountSecretName(name, account), value),
      delete: (name: string) => secrets.delete(accountSecretName(name, account)),
    },
  };
}

/** Values typed under the adapter's names, renamed to the account's. */
export function accountTyped(
  typed: ReadonlyMap<string, Secret>,
  account: string | undefined,
): ReadonlyMap<string, Secret> {
  if (account === undefined) return typed;
  return new Map([...typed].map(([name, value]) => [accountSecretName(name, account), value]));
}
