// Work that must not overlap, one line per name: what is asked for while something runs waits for it.
// In this process only.

/** The last work of each line. */
const running = new Map<string, Promise<unknown>>();

/** Runs `work` after everything that was put in `line` before it, whether that failed or not. */
export function inTurn<T>(line: string, work: () => Promise<T>): Promise<T> {
  const next = (running.get(line) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  running.set(line, settled);
  void settled.then(() => {
    if (running.get(line) === settled) running.delete(line);
  });
  return next;
}
