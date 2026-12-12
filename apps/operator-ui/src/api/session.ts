// The token holder. This story keeps the token in memory only; sign-in, `sessionStorage` and
// "stay signed in" belong to `ui-auth-session`, which supplies another `Session` with the same shape.
// The token is only ever sent in the `Authorization` header: never a URL, a cookie or a log.

export interface Session {
  token(): string | null;
  set(token: string): void;
  clear(): void;
  /** Called on every change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createMemorySession(initial: string | null = null): Session {
  let current = initial;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    token: () => current,
    set(token) {
      current = token;
      notify();
    },
    clear() {
      if (current === null) return;
      current = null;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
