import { z } from 'zod';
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
  input: doctorInput,
  output: doctorOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    return ctx.services.doctor(ctx.home);
  },
};
