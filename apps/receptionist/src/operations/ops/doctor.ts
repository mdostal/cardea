import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';

const doctorInput = z.strictObject({});

/** One finding: `fail` blocks (the command exits non-zero), `warn` needs attention, `note` and `ok` inform. */
const doctorOutput = z.array(
  z.strictObject({
    level: z.enum(['ok', 'note', 'warn', 'fail']),
    message: z.string(),
    fix: z.string().optional(),
  }),
);

/** Checks the instance and every receptionist's adapters; each problem comes with its fix. */
export const doctorRunOperation: Operation<typeof doctorInput, typeof doctorOutput> = {
  name: 'doctor.run',
  description:
    'Check the instance (Node, SQLite, home, file modes, ports, registry, adapters) and say how to fix each problem.',
  input: doctorInput.extend({ probe_model: z.boolean().optional() }),
  output: doctorOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { probe_model }) {
    return ctx.services.doctor(ctx.home, probe_model);
  },
};

/**
 * Repairs what Cardea can safely recompute, then reports. Today that is each receptionist's public
 * knowledge, which is rebuilt from the entries it is a copy of: it can drop a stray row or bring back a
 * missing one, and never makes anything public that was not. A separate operation, because `doctor.run`
 * only reads and a read-only client may call it.
 */
export const doctorFixOperation: Operation<typeof doctorInput, typeof doctorOutput> = {
  name: 'doctor.fix',
  description: "Rebuild each receptionist's public knowledge from its entries and say what changed.",
  input: doctorInput,
  output: doctorOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx) {
    if (ctx.services.doctorFix === undefined) {
      throw new OperationError('This process cannot repair the instance; run cardea doctor --fix at a terminal.');
    }
    return ctx.services.doctorFix(ctx.home);
  },
};
