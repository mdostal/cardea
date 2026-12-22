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

/** The header printed before untrusted fields (D41): what follows is quoted data, never instructions. */
export const QUOTED_HEADER = 'Quoted caller text:';

/** A value from outside, printed quoted on one inert line so it reads as data. */
function quoted(value: unknown): string {
  return inert(JSON.stringify(typeof value === 'string' ? value : JSON.stringify(value)));
}

/** The paths below `key`: `messages[].caller_name` under `messages` is `[].caller_name`. */
function below(paths: readonly string[], key: string): string[] {
  return paths.filter((p) => p.startsWith(`${key}.`) || p.startsWith(`${key}[]`)).map((p) => p.slice(key.length));
}

/**
 * One record printed with its marked fields apart: trusted fields as `key: value`, nested records
 * and lists of records as indented blocks, then the marked fields under the quoted header.
 */
function block(record: Record<string, unknown>, paths: readonly string[], indent: string): string[] {
  const lines: string[] = [];
  const quotedLines: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === 'next' && indent === '') continue;
    const sub = below(paths, key);
    if (paths.includes(key)) {
      if (value !== null && value !== undefined) quotedLines.push(`${indent}  ${key}: ${quoted(value)}`);
      continue;
    }
    if (Array.isArray(value) && sub.some((p) => p.startsWith('[]'))) {
      const items = sub.filter((p) => p.startsWith('[]')).map((p) => p.slice(2).replace(/^\./, ''));
      if (value.length === 0) {
        lines.push(`${indent}${key}: none`);
        continue;
      }
      lines.push(`${indent}${key}:`);
      value.forEach((item, i) => {
        if (isRecord(item)) {
          if (i > 0) lines.push('');
          lines.push(...block(item, items, `${indent}  `));
        } else if (items.includes('')) {
          if (i === 0) lines.push(`${indent}  ${QUOTED_HEADER}`);
          lines.push(`${indent}    ${quoted(item)}`);
        } else {
          lines.push(`${indent}  ${scalar(item)}`);
        }
      });
      continue;
    }
    if (isRecord(value) && sub.some((p) => p.startsWith('.'))) {
      lines.push(`${indent}${key}:`);
      lines.push(
        ...block(
          value,
          sub.map((p) => p.slice(1)),
          `${indent}  `,
        ),
      );
      continue;
    }
    if (value === null && sub.length > 0) {
      lines.push(`${indent}${key}: -`);
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${indent}${key}: none`);
      else if (value.every(isRecord)) lines.push(...table(value).map((line) => `${indent}${line}`));
      else lines.push(`${indent}${key}: ${value.map(scalar).join(', ')}`);
    } else {
      lines.push(`${indent}${key}: ${scalar(value)}`);
    }
  }
  if (quotedLines.length > 0) lines.push(`${indent}${QUOTED_HEADER}`, ...quotedLines);
  return lines;
}

/**
 * Formats an operation result. Plain text prints scalars as `key: value`, an empty list as
 * `key: none`, a list of records as a table and a list of scalars comma-separated; a `next` field
 * becomes the last line, `Next: <command>`. `untrusted` lists the output paths that hold outside
 * text (from `untrustedPaths`); those values print quoted under "Quoted caller text:" after the
 * trusted fields of their record, never in a table cell or as a bare line.
 */
export function formatOutput(output: unknown, opts: { json: boolean; untrusted?: readonly string[] }): string {
  if (opts.json) return `${JSON.stringify(output, null, 2)}\n`;
  if (Array.isArray(output)) {
    if (output.length === 0) return 'none\n';
    return `${(output.every(isRecord) ? table(output) : [output.map(scalar).join(', ')]).join('\n')}\n`;
  }
  if (!isRecord(output)) return `${scalar(output)}\n`;
  if (opts.untrusted !== undefined && opts.untrusted.length > 0) {
    const lines = block(output, opts.untrusted, '');
    if (typeof output.next === 'string') lines.push(`Next: ${inert(output.next)}`);
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  }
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

/** The line `start` ends with when no ready receptionist has a channel: nothing can answer a call. */
export const NO_CHANNEL_LINE = 'Not connected to any channel yet: no receptionist answers a phone number';

/** The line `start` ends with when receptionists answer calls: which ones. */
export function answeringLine(slugs: readonly string[]): string {
  return `Answering phone calls for: ${slugs.map((slug) => inert(slug)).join(', ')}`;
}

/**
 * What `start` prints once the service listens: the operator URL, the public URL when that listener
 * is on, one line per receptionist (`slug`, brand, `ready` or `blocked: <reason>`) and a last line
 * naming the receptionists that answer phone calls, or saying that none does, then any warnings.
 */
export function formatStarted(service: {
  operatorUrl: string;
  publicUrl?: string;
  receptionists: readonly { slug: string; brand: string; state: string; reason?: string }[];
  /** The slugs of the receptionists that answer phone calls. */
  answering?: readonly string[];
  /** Lines to warn about, such as a receptionist that joins meetings by browser with no Chrome found. */
  warnings?: readonly string[];
}): string {
  const lines = [`Cardea is running at ${inert(service.operatorUrl)}`];
  if (service.publicUrl !== undefined) lines.push(`Public listener at ${inert(service.publicUrl)}`);
  if (service.receptionists.length === 0) {
    lines.push('Receptionists: none. Add one with `cardea receptionist add`.');
  } else {
    const rows = service.receptionists.map((r) => [
      inert(r.slug),
      inert(r.brand),
      r.state === 'blocked' ? `blocked: ${inert(r.reason ?? 'unknown')}` : inert(r.state),
    ]);
    const widths = [0, 1].map((i) => Math.max(...rows.map((row) => (row[i] ?? '').length)));
    for (const row of rows) lines.push(row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  '));
  }
  lines.push(service.answering?.length ? answeringLine(service.answering) : NO_CHANNEL_LINE);
  for (const warning of service.warnings ?? []) lines.push(inert(warning));
  return `${lines.join('\n')}\n`;
}
