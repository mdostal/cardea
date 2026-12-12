// A `matchMedia` that answers width queries for a chosen viewport width, so layout tests need no
// real browser. Supports `(min-width: Npx)` and `(max-width: Npx)`, joined with `and`.
let width = 400;
const lists = new Set<{ query: string; listeners: Set<() => void> }>();

function matches(query: string): boolean {
  return query.split(/\s+and\s+/).every((part) => {
    const match = /\((min|max)-width:\s*(\d+)px\)/.exec(part);
    if (!match) return false;
    const limit = Number(match[2]);
    return match[1] === 'min' ? width >= limit : width <= limit;
  });
}

export function mockViewport(next: number) {
  width = next;
  window.matchMedia = ((query: string) => {
    const entry = { query, listeners: new Set<() => void>() };
    lists.add(entry);
    return {
      get matches() {
        return matches(query);
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => entry.listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => entry.listeners.delete(listener),
      addListener: (listener: () => void) => entry.listeners.add(listener),
      removeListener: (listener: () => void) => entry.listeners.delete(listener),
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  for (const entry of lists) for (const listener of entry.listeners) listener();
}
