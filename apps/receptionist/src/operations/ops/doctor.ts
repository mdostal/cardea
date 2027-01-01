import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const doctorInput = z.strictObject({});

/** One finding: `fail` blocks (the command exits non-zero), `warn` needs attention, `note` and `ok` inform. */
const doctorOutput = z.array(
  z.strictObject({
    level: z.enum(['ok', 'note', 'warn', 'fail']),
    message: z.string(),
    fix: z.string().optional(),
  }),
);

const runInput = doctorInput.extend({
  probe_model: z.boolean().optional(),
  slug: slugField.optional(),
  meetings: z.boolean().optional(),
});
/** Checks the instance and every receptionist's adapters; each problem comes with its fix. */
export const doctorRunOperation: Operation<typeof runInput, typeof doctorOutput> = {
  name: 'doctor.run',
  description:
    'Check the instance (Node, SQLite, home, file modes, ports, registry, adapters) or use slug and meetings=true to check a meeting seat on the separate display, Google access and one Gemini Live turn.',
  input: runInput,
  slugArg: 'slug',
  output: doctorOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { probe_model, slug, meetings }) {
    if (meetings || slug !== undefined) {
      if (!slug || !meetings || probe_model || !ctx.services.meetingDoctor)
        throw new OperationError('Use cardea doctor <slug> --meetings on its own.');
      return ctx.services.meetingDoctor(ctx.home, slug);
    }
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

const installed = z.strictObject({ message: z.string() });
export const setupChromeOperation: Operation<typeof doctorInput, typeof installed> = {
  name: 'setup.chrome',
  description: 'Install Google Chrome Stable for meeting seats on Linux (x64 or arm64).',
  input: doctorInput,
  output: installed,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['admin'],
  class: 'approval_required',
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: false,
    describe: () =>
      'Download Google Chrome from Google for this install, so a receptionist can join meetings. It changes nothing else on this machine.',
  },
  async handler(ctx) {
    if (!ctx.services.setupChrome) throw new OperationError('Chrome setup is unavailable.');
    try {
      await ctx.services.setupChrome(ctx.home);
    } catch {
      throw new OperationError(
        'Chrome setup failed. Check Linux (x64 or arm64), dpkg-deb, access to dl.google.com and whether chrome-stable already exists.',
      );
    }
    return { message: 'Installed Google Chrome Stable.' };
  },
};
