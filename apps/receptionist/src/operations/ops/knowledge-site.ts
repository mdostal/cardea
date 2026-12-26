import { createHash } from 'node:crypto';
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { DRAFT_TOPICS, TO_AN_ASSISTANT } from '../../knowledge/draft.js';
import { PAGE_MAX_CHARS, plainLine } from '../../knowledge/page-lines.js';
import { extract, readSite } from '../../knowledge/site.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { requireTerminalApproval, withKnowledge } from './knowledge.js';
import { switchOnAnswering } from './knowledge-draft.js';

const outside = () => untrusted(z.string(), { source: 'party' });
const scan = z.strictObject({
  from: z.union([
    z.string().max(2000),
    z.strictObject({ name: z.string().max(200), text: z.string().max(PAGE_MAX_CHARS) }),
  ]),
  linked: z.boolean().default(false),
});
const page = z.strictObject({
  source: outside(),
  links: z.array(outside()),
  brand: z.array(z.strictObject({ field: outside(), value: outside() })),
  facts: z.array(z.strictObject({ topic: z.enum(DRAFT_TOPICS), title: outside(), body: outside() })),
});
export const scanOperation: Operation<typeof scan, typeof page> = {
  name: 'knowledge.scan',
  description:
    'Read a public site page and its sitemap or a local text file into reviewable facts and brand suggestions. Follow returned links with linked set, up to 40 pages total.',
  input: scan,
  output: page,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: false,
  async handler(_ctx, { from, linked }) {
    if (typeof from !== 'string')
      return extract(from.text, /\.html?$/i.test(from.name) || /<(html|h1|p)\b/i.test(from.text), plainLine(from.name));
    try {
      return await readSite(from, !linked);
    } catch {
      throw new RefusedOperationError(
        'Could not read that public HTTPS page. Check the address and robots rules or paste the text.',
      );
    }
  },
};

const words = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine(
      (value) => value === plainLine(value) && !TO_AN_ASSISTANT.test(value),
      'Use one plain line about the business.',
    );
const publish = z.strictObject({
  review: z.strictObject({
    targets: z.array(slugField).min(1).max(40),
    facts: z
      .array(z.strictObject({ title: words(120), body: words(600), topic: z.enum(DRAFT_TOPICS) }))
      .min(1)
      .max(800),
    answering: z.boolean(),
  }),
});
const result = z.strictObject({ added: z.number() });
const details = ({ review }: z.infer<typeof publish>) =>
  review.facts.map(({ title, body }, i) => `${i + 1}. ${JSON.stringify(title)} — ${JSON.stringify(body)}`);
export const publishOperation: Operation<typeof publish, typeof result> = {
  name: 'knowledge.publish',
  description:
    'Approve exact public facts for selected receptionists in this install and optionally enable answering. API and MCP only request approval.',
  input: publish,
  output: result,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'always: publishes caller-facing text',
  approvalDetails: details,
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ review }) =>
      `Publish ${review.facts.length} public entries on ${review.targets.join(', ')}.${review.answering ? ' Switch on answering on calls, meetings and connected channels.' : ''}`,
    preview: async (_, input) => details(input).join('\n'),
  },
  async handler(ctx, { review }) {
    requireTerminalApproval(ctx, 'Publishing company facts');
    const targets = new Set(review.targets);
    const rows = await ctx.services.listReceptionists(ctx.home);
    for (const slug of targets) {
      if (!rows.some((row) => row.slug === slug && row.state === 'ready'))
        throw new RefusedOperationError('Choose ready receptionists in this install.');
      if (review.answering) {
        const can = await ctx.services.previewAnswerRules(ctx.home, { slug, change: {} });
        if (!can.ok) throw new RefusedOperationError(can.reason);
      }
    }
    let added = 0;
    for (const slug of targets) {
      await withKnowledge(ctx, slug, async (knowledge) => {
        const taken = new Set((await knowledge.listEntries()).map((entry) => entry.id));
        for (const { title, body, topic } of review.facts) {
          const id =
            'site-' +
            createHash('sha256')
              .update(JSON.stringify([title, body]))
              .digest('hex')
              .slice(0, 32);
          if (taken.has(id)) continue;
          await knowledge.addEntry({
            id,
            title,
            body,
            kind: topic === 'question' ? 'faq' : topic === 'offer' ? 'offer' : topic === 'policies' ? 'policy' : 'info',
            public: true,
          });
          taken.add(id);
          added++;
        }
      });
      if (review.answering) await switchOnAnswering(ctx, slug);
    }
    return { added };
  },
};
