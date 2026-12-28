import { z } from 'zod';
import { CLEAN_REQUIRED, changeTrust, REPLY_KINDS, trustList } from '../../replies/trust.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Store } from '../../store/sqlite.js';
import { dailyReport, yesterday } from '../../triage/report.js';
import { TRIAGE_ROUTES } from '../../triage/types.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName, settingWords } from './plain-words.js';

const desk = z.strictObject({ slug: slugField });
const key = desk.extend({ route: z.enum(TRIAGE_ROUTES), kind: z.enum(REPLY_KINDS) });
const result = z.strictObject({ promoted: z.boolean() });
const counts = z.strictObject({
  route: z.string(),
  kind: z.string(),
  approved: z.number(),
  edited: z.number(),
  dropped: z.number(),
  clean: z.number(),
  promoted: z.boolean(),
  suggest: z.boolean(),
});
const list = z.strictObject({ required: z.number(), records: z.array(counts) });
const reportInput = desk.extend({ day: z.iso.date().optional() });
const report = z.strictObject({
  day: z.string(),
  routes: z.array(z.strictObject({ route: z.enum(TRIAGE_ROUTES), count: z.number() })),
  automatic: z.number(),
  waiting: z.number(),
  quarantined: z.number(),
  links: z.array(z.string()),
});
const surfaces = { cli: true, api: true, mcp: true } as const;

async function withDesk<T>(ctx: OperationContext, { slug }: z.infer<typeof desk>, fn: (store: Store) => Promise<T>) {
  const file = await openReceptionistFile(ctx.home, slug);
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}
export const trustListOperation: Operation<typeof desk, typeof list> = {
  name: 'trust.list',
  description: 'See approvals, edits, drops and suggested promotions by route and kind.',
  input: desk,
  output: list,
  surfaces,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, input) =>
    withDesk(ctx, input, async (store) => ({ required: CLEAN_REQUIRED, records: await trustList(store) })),
};
export const inboundReportOperation: Operation<typeof reportInput, typeof report> = {
  name: 'inbound.report',
  description:
    'Show routes and automatic sends for one UTC date (default yesterday), current queues and operator links.',
  input: reportInput,
  output: report,
  surfaces,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, input) => withDesk(ctx, input, (store) => dailyReport(store, input.day ?? yesterday())),
};
const promoteText = ({ slug, route, kind }: z.infer<typeof key>): string =>
  `Let ${slug} send ${settingWords(kind)} replies to ${settingWords(route)} messages without your approval, on every connection that sorts mail by itself.`;

export const promoteOperation: Operation<typeof key, typeof result> = {
  name: 'trust.promote',
  description:
    'Allow this kind of reply on this route to go out automatically under auto_screen after terminal approval.',
  input: key,
  output: result,
  surfaces,
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  approvalSummary: byName(promoteText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: promoteText,
  },
  async handler(ctx, input) {
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt')
      throw new OperationError('Confirm promotion at the terminal.');
    if (!(await withDesk(ctx, input, (store) => changeTrust(store, input, true))))
      throw new OperationError(`First approve ${CLEAN_REQUIRED} consecutive drafts unchanged.`);
    return { promoted: true };
  },
};
export const demoteOperation: Operation<typeof key, typeof result> = {
  name: 'trust.demote',
  description: 'Stop automatic replies of this kind on this route.',
  input: key,
  output: result,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    await withDesk(ctx, input, (store) => changeTrust(store, input, false));
    return { promoted: false };
  },
};
export const TRUST_OPERATIONS = [
  trustListOperation,
  promoteOperation,
  demoteOperation,
  inboundReportOperation,
] as const;
