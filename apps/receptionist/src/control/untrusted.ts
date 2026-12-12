// The untrusted-field marker for operation output schemas (D41). The seam is the one
// `f6b-untrusted-envelope` describes: `untrusted(schema, { source })` marks an output field that
// can hold outside text, and `untrustedPaths(schema)` lists the marked JSON paths so the API and
// MCP surfaces return those fields only in the separate `untrusted` envelope and the CLI prints them
// under a "Quoted caller text:" header. The envelope builder, caps and the registry deny-list check
// belong to that foundation story and extend this file; only the marker and the path walk live here.
import { z } from 'zod';
import type { UntrustedSource } from '../events/types.js';

export interface UntrustedMeta {
  source: UntrustedSource;
}

/** Where the marks live: a Zod registry, so a marked schema stays the same object. */
export const untrustedRegistry = z.registry<UntrustedMeta>();

/** Marks `schema` as a field that holds outside text from `source`. Returns the same schema. */
export function untrusted<S extends z.ZodType>(schema: S, meta: UntrustedMeta): S {
  untrustedRegistry.add(schema, meta);
  return schema;
}

function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (;;) {
    if (untrustedRegistry.has(current)) return current;
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable || current instanceof z.ZodDefault) {
      current = current.unwrap() as z.ZodType;
      continue;
    }
    return current;
  }
}

/**
 * The JSON paths of every marked field in `schema`, with their source. Objects add `.<key>`,
 * arrays add `[]`: `messages[].caller_name`, `transcript[].text`.
 */
export function untrustedPaths(schema: z.ZodType, prefix = ''): { path: string; source: UntrustedSource }[] {
  const inner = unwrap(schema);
  const meta = untrustedRegistry.get(inner);
  if (meta !== undefined) return [{ path: prefix, source: meta.source }];
  if (inner instanceof z.ZodObject) {
    return Object.entries(inner.shape as Record<string, z.ZodType>).flatMap(([key, value]) =>
      untrustedPaths(value, prefix === '' ? key : `${prefix}.${key}`),
    );
  }
  if (inner instanceof z.ZodArray) return untrustedPaths(inner.element as z.ZodType, `${prefix}[]`);
  return [];
}
