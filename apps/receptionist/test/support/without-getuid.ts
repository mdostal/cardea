// PANT-3717: runs `body` as on a system without `process.getuid` (Windows), then puts it back.
export async function withoutGetuid<T>(body: () => Promise<T> | T): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(process, 'getuid');
  Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
  try {
    return await body();
  } finally {
    if (own === undefined) delete (process as { getuid?: unknown }).getuid;
    else Object.defineProperty(process, 'getuid', own);
  }
}
