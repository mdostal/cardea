// The register of persona findings (docs/research/persona-sim/blockers.yaml): the one function that writes
// a finding's status into it. The setup-pages check (setup-pages.mjs) uses it here; the newcomer check,
// which lives in the cardea-ops repository, imports it from this checkout.

/**
 * Sets a finding's status in the register text (blockers.yaml) and nothing else: `status`, `fixed_by` and
 * `run` of that entry change; `accepted`, the operator's field, and every other line stay as they are.
 */
export function markFinding(text, id, { status, fixed_by, run }) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `  - id: ${id}`);
  if (start === -1) throw new Error(`blockers: no entry ${id}`);
  let end = lines.findIndex((line, at) => at > start && /^ {2}- /.test(line));
  if (end === -1) end = lines.length;
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
  const entry = lines.slice(start, end);
  const kept = [];
  for (let at = 0; at < entry.length; at += 1) {
    const line = entry[at];
    if (/^ {4}(status|run):/.test(line)) continue;
    if (/^ {4}fixed_by:/.test(line)) {
      while (at + 1 < entry.length && /^ {6}/.test(entry[at + 1])) at += 1;
      continue;
    }
    kept.push(line);
  }
  const added = [`    status: ${status}`];
  if (status === 'fixed') {
    if (!fixed_by?.ticket || !fixed_by?.test) throw new Error('fixed needs fixed_by with a ticket and a test');
    added.push('    fixed_by:', `      ticket: ${fixed_by.ticket}`, `      test: ${fixed_by.test}`);
  }
  if (run !== undefined) added.push(`    run: ${run}`);
  const acceptedAt = kept.findIndex((line) => /^ {4}accepted:/.test(line));
  const at = acceptedAt === -1 ? kept.length : acceptedAt;
  kept.splice(at, 0, ...added);
  return [...lines.slice(0, start), ...kept, ...lines.slice(end)].join('\n');
}
