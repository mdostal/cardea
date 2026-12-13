// Surface-layer confirmation helper (F6b, B6b.7).
// Operations outside the `approval_required` class that declare `confirm` accept an optional
// `confirm: string` field in their API and MCP input, generated here rather than hand-written
// per operation. The value must equal `describe(input)` exactly; otherwise `confirm_required`.
import { z } from 'zod';
import type { AnyOperation } from '../operations/types.js';

/**
 * Extends `op.input` with `confirm?: string` for operations outside the `approval_required` class
 * that declare `confirm` (B6b.7). Returns `op.input` unchanged otherwise.
 */
export function extendInputWithConfirm(op: AnyOperation): z.ZodTypeAny {
  if (op.confirm === undefined || op.class === 'approval_required') return op.input;
  if (!(op.input instanceof z.ZodObject)) return op.input;
  if ('confirm' in op.input.shape) return op.input;
  return op.input.extend({ confirm: z.string().optional() });
}

export type ConfirmCheckResult =
  | { ok: true; input: unknown; confirmed: boolean }
  | { ok: false; expected: string };

/**
 * Strips the surface-level `confirm` field (unless the operation's own schema declares it),
 * parses the operation input, and verifies `confirm === op.confirm.describe(parsed)` when
 * `op.confirm.required(parsed)` is true.
 */
export function checkSurfaceConfirm(op: AnyOperation, rawInput: unknown): ConfirmCheckResult {
  let confirmValue: unknown;
  let cleanInput: unknown = rawInput;
  const opDeclaresConfirm = op.input instanceof z.ZodObject && 'confirm' in op.input.shape;

  if (rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const record = rawInput as Record<string, unknown>;
    if ('confirm' in record) {
      confirmValue = record.confirm;
      if (!opDeclaresConfirm) {
        const { confirm: _dropped, ...rest } = record;
        cleanInput = rest;
      }
    }
  }

  const parsed = op.input.parse(cleanInput);
  if (op.confirm === undefined || !op.confirm.required(parsed)) {
    return { ok: true, input: parsed, confirmed: false };
  }

  const expected = op.confirm.describe(parsed);
  if (typeof confirmValue === 'string' && confirmValue === expected) {
    return { ok: true, input: parsed, confirmed: true };
  }
  return { ok: false, expected };
}
