// Lines of a call that Cardea did not hear itself (PANT-4312, migration 0097): they are stored after the call's own and
// belong where their time says. Everything that shows or reads a whole conversation puts them there.

/** Where each kept line belongs. A line without a time stays with the one before it. */
export function placed<T extends { at_ms: number | null; source: string | null }>(rows: readonly T[]): T[] {
  if (rows.every(({ source }) => source === null)) return [...rows];
  let last = 0;
  return rows
    .map((row) => {
      const at = row.at_ms ?? last;
      // Only the call's own lines carry the time on: they are in order.
      if (row.source === null) last = at;
      return { row, at };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => row);
}
