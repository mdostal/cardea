// Prints operation results: JSON with --json, otherwise plain text. Values can hold text an operator
// or a caller typed (a brand, a blurb), so plain text escapes control characters: nothing printed
// can move the cursor, clear the screen or fake a line.

/** Escapes control characters (terminal escapes, newlines, NUL) so a value prints as one inert line. */
export function inert(value: string): string {
  return value.replace(/\p{Cc}/gu, (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}}`);
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return inert(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return inert(JSON.stringify(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function table(rows: readonly Record<string, unknown>[]): string[] {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cells = [keys, ...rows.map((row) => keys.map((key) => scalar(row[key])))];
  const widths = keys.map((_, i) => Math.max(...cells.map((line) => (line[i] ?? '').length)));
  return cells.map((line) =>
    line
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd(),
  );
}

/**
 * Formats an operation result. Plain text prints scalars as `key: value`, an empty list as
 * `key: none`, a list of records as a table and a list of scalars comma-separated; a `next` field
 * becomes the last line, `Next: <command>`.
 */
export function formatOutput(output: unknown, opts: { json: boolean }): string {
  if (opts.json) return `${JSON.stringify(output, null, 2)}\n`;
  if (!isRecord(output)) return `${scalar(output)}\n`;
  const lines: string[] = [];
  for (const [key, value] of Object.entries(output)) {
    if (key === 'next') continue;
    if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${key}: none`);
      else if (value.every(isRecord)) lines.push(...table(value));
      else lines.push(`${key}: ${value.map(scalar).join(', ')}`);
    } else {
      lines.push(`${key}: ${scalar(value)}`);
    }
  }
  if (typeof output.next === 'string') lines.push(`Next: ${inert(output.next)}`);
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** Formats an error for stderr: one inert line per message, starting with `error:`. */
export function formatError(message: string): string {
  return `${message
    .split('\n')
    .map((line) => `error: ${inert(line)}`)
    .join('\n')}\n`;
}
