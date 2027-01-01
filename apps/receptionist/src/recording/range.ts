/** One byte range, the only kind passed on. */
export const BYTE_RANGE = /^bytes=(\d{0,15})-(\d{0,15})$/;

/** `bytes=a-b` as offsets into `total` bytes; undefined when it cannot be met. */
export function rangeOf(header: string, total: number): { start: number; end: number } | undefined {
  const match = BYTE_RANGE.exec(header);
  if (match === null) return undefined;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return undefined;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || total === 0) return undefined;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(first);
  const end = last === '' ? total - 1 : Math.min(Number(last), total - 1);
  return start > end || start >= total ? undefined : { start, end };
}
