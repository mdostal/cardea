import { type Logger, pino } from 'pino';
import { redact } from './redact.js';

export type { Logger };

export interface LoggerOptions {
  level?: string;
  destination?: NodeJS.WritableStream;
}

/**
 * A pino logger where every record passes `redact()`: the merging object before serialization (so a
 * Secret is caught by type), and the finished line before it is written (so child bindings and
 * serializer output are caught too). A line that cannot be re-read is dropped for a marker.
 */
export function createLogger(opts: LoggerOptions = {}): Logger {
  const toRecord = (value: unknown) => redact(value) as Record<string, unknown>;
  return pino(
    {
      level: opts.level ?? 'info',
      serializers: { err: (err: unknown) => redact(pino.stdSerializers.err(err as Error)) },
      formatters: { log: toRecord, bindings: toRecord },
      hooks: { streamWrite: redactLine },
    },
    opts.destination ?? process.stdout,
  );
}

function redactLine(line: string): string {
  try {
    return `${JSON.stringify(redact(JSON.parse(line)))}\n`;
  } catch {
    return `${JSON.stringify({ level: 50, time: Date.now(), msg: '[unloggable record]' })}\n`;
  }
}
