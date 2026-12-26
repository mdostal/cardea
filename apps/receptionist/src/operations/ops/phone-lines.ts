import { z } from 'zod';
import { assistantSlugField } from '../../assistants/model.js';
import { readLineAssistant, readRole } from '../../assistants/store.js';
import { runningService } from '../../home/run-file.js';
import { changeLine, importLines, lines } from '../../phone/lines.js';
import { mayReach, type Operation } from '../types.js';
import { slugField } from './fields.js';

const number = z.string().regex(/^\+[1-9]\d{6,14}$/);
const list = z.strictObject({});
const inventory = z.strictObject({
  lines: z.array(
    z.strictObject({
      number,
      label: z.string(),
      account: z.string(),
      target: z.string(),
      assistant: z.string(),
      allowed: z.array(z.string()),
      company: z.string(),
      live: z.boolean(),
      last_call: z.number().nullable(),
    }),
  ),
});
const surfaces = { cli: true, api: true, mcp: true };
export const listLines: Operation<typeof list, typeof inventory> = {
  name: 'numbers.list',
  description: 'List phone numbers, who answers, the carrier, binding status and time of the last call.',
  input: list,
  output: inventory,
  surfaces,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    await importLines(ctx.home);
    const result = [];
    const running = Boolean(runningService(ctx.home)?.publicUrl);
    for (const line of await lines(ctx.home)) {
      const { account, target, number, label, last_call } = line;
      if (!target || !mayReach(ctx, target) || !mayReach(ctx, account)) continue;
      const role = await readRole(ctx.home, target);
      const assistant =
        line.assistant ?? (await readLineAssistant(ctx.home, target)) ?? role?.pairing.defaultAssistant ?? target;
      result.push({
        account,
        target,
        number,
        label,
        last_call,
        assistant,
        allowed: line.assistant ? (JSON.parse(line.allowed) as string[]) : [assistant],
        company: line.carrier.replace(/^numbers\./, ''),
        live: running && Boolean(line.bound) && role?.pairing.audience === 'outside',
      });
    }
    return { lines: result };
  },
};

const assign = z.strictObject({
  number,
  target: slugField,
  assistant: assistantSlugField,
  label: z.string().trim().max(80).default(''),
  allowed: z.array(assistantSlugField).default([]),
});
const release = z.strictObject({ number });
const output = z.strictObject({ message: z.string() });
export const assignLine: Operation<typeof assign, typeof output> = {
  name: 'numbers.assign',
  description: 'Route future calls to one outside receptionist and choose its allowed assistants and default.',
  input: assign,
  output,
  surfaces,
  scopes: ['write'],
  mutates: true,
  slugArg: 'target',
  confirm: {
    required: () => true,
    describe: ({ number, target }) => `Send future calls on ${number} to ${target}.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    await importLines(ctx.home);
    await changeLine(ctx.home, input.number, (slug) => mayReach(ctx, slug), input);
    return { message: `Future calls go to ${input.target}.` };
  },
};
const notice = 'The phone company keeps charging until you cancel there.';
export const releaseLine: Operation<typeof release, typeof output> = {
  name: 'numbers.release',
  description: `Stop answering this number. ${notice}`,
  input: release,
  output,
  surfaces,
  scopes: ['write'],
  mutates: true,
  confirm: { required: () => true, describe: ({ number }) => `Stop answering ${number}? ${notice}`, scriptable: true },
  async handler(ctx, input) {
    await importLines(ctx.home);
    await changeLine(ctx.home, input.number, (slug) => mayReach(ctx, slug));
    return { message: notice };
  },
};
