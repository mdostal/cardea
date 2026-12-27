// Reading and sharing company facts before a receptionist exists to hold a list (PANT-3520, used by the start page of
// PANT-3527). `knowledge.scan` reads one page or text and stores nothing: the caller follows the links it names.
// `knowledge.publish` asks for one approval of exactly the facts it is given. Both use the reader and the approval
// path of the Knowledge screen (knowledge-facts.ts), so the same checks hold.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { TO_AN_ASSISTANT } from '../../knowledge/draft.js';
import { pageName } from '../../knowledge/page.js';
import { PAGE_MAX_CHARS, plainLine } from '../../knowledge/page-lines.js';
import { readSite, type SitePage, siteAddress } from '../../knowledge/site.js';
import { FACT_BODY_MAX, FACT_TITLE_MAX, factsOfPage } from '../../knowledge/site-facts.js';
import { type FoundLook, lookOf } from '../../knowledge/site-look.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, Operation } from '../types.js';
import { slugField } from './fields.js';
import { requireTerminalApproval, withKnowledge } from './knowledge-access.js';
import { grantPublicFacts, switchOnAnswering } from './knowledge-answering.js';
import { formatOf } from './knowledge-draft.js';
import { chosenReaders, readerLines } from './knowledge-facts.js';
import { listed, receptionistNames } from './plain-words.js';

const outside = () => untrusted(z.string(), { source: 'party' });
const surfaces = { cli: true, api: true, mcp: true };

const TOPICS = [
  'company',
  'audience',
  'start',
  'price',
  'offer',
  'question',
  'hours',
  'contact',
  'people',
  'policies',
] as const;
type Topic = (typeof TOPICS)[number];
const TOPIC_OF = {
  company: 'company',
  services: 'offer',
  prices: 'price',
  questions: 'question',
  contact: 'contact',
  people: 'people',
  policies: 'policies',
} as const;
const LOOK_NAMES = { name: 'Name', logo: 'Logo', colour: 'Colour' } as const;
const LINKS_MAX = 60;

const scanInput = z.strictObject({
  from: z.union([
    z.string().min(1).max(2000),
    z.strictObject({ name: z.string().max(200), text: z.string().max(PAGE_MAX_CHARS) }),
  ]),
  /** The address is a link an earlier answer named, so the sitemap and the look are not read again. */
  linked: z.boolean().default(false),
});
const scanOutput = z.strictObject({
  source: outside(),
  /** Pages of the same site its robots rules allow, the most useful first. */
  links: z.array(outside()),
  brand: z.array(z.strictObject({ field: outside(), value: outside() })),
  facts: z.array(z.strictObject({ topic: z.enum(TOPICS), title: outside(), body: outside() })),
});

const factsIn = (...page: Parameters<typeof factsOfPage>) =>
  factsOfPage(...page).facts.map(({ group, title, body }) => ({
    topic: title === 'Opening hours' ? ('hours' as const) : (TOPIC_OF[group] satisfies Topic),
    title,
    body,
  }));
const brandIn = (looks: readonly FoundLook[]) =>
  looks.map(({ field, value }) => ({
    field: field === 'link' ? new URL(value).hostname.replace(/^www\./, '') : LOOK_NAMES[field],
    value,
  }));

/** `link` under the host that was asked for, so a client that follows only that host follows it. */
function underHost(link: URL, asked: URL): string {
  const url = new URL(link);
  url.hostname = asked.hostname;
  return pageName(url.href);
}

export const knowledgeScanOperation: Operation<typeof scanInput, typeof scanOutput> = {
  name: 'knowledge.scan',
  description:
    'Read one public page, or a text, Markdown or HTML file, into facts and what it shows of the company’s look, and store nothing. For an address it also names the pages of the site worth reading next: pass each with linked. To read a whole site into the checked list of a receptionist, use knowledge.site.read.',
  input: scanInput,
  output: scanOutput,
  surfaces,
  scopes: ['write'],
  mutates: false,
  async handler(_ctx, { from, linked }) {
    if (typeof from !== 'string') {
      const format = formatOf(from.name, from.text);
      // Its addresses mean nothing without a site, so only its name and colour are of use.
      const { looks } = lookOf(format === 'html' ? from.text : '', new URL('https://example.invalid/'));
      return {
        source: plainLine(from.name),
        links: [],
        brand: brandIn(looks),
        facts: factsIn(from.text, format),
      };
    }
    let page: SitePage | undefined;
    let looks: FoundLook[] = [];
    let links: URL[] = [];
    const { end, reason } = await readSite(from, {
      going: async () => true,
      page: async (read) => {
        page = read;
      },
      ...(linked
        ? {}
        : {
            look: async (found) => {
              looks = found;
            },
          }),
      onePage: {
        sitemap: !linked,
        next: (found) => {
          links = found;
        },
      },
    });
    if (end === 'failed' || page === undefined) {
      throw new RefusedOperationError(reason ?? 'The page could not be read. Paste its text instead.');
    }
    const asked = new URL(siteAddress(from));
    return {
      source: page.url,
      links: links.slice(0, LINKS_MAX).map((link) => underHost(link, asked)),
      brand: brandIn(looks),
      facts: page.text === undefined ? [] : factsIn(page.text, page.format ?? 'html', page.url),
    };
  },
};

const words = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) => value === plainLine(value) && !TO_AN_ASSISTANT.test(value),
      'must be one plain line about the company',
    );
const publishInput = z.strictObject({
  review: z.strictObject({
    /** The first one holds the facts; the others are let use them. */
    targets: z.array(slugField).min(1).max(40),
    facts: z
      .array(z.strictObject({ title: words(FACT_TITLE_MAX), text: words(FACT_BODY_MAX), topic: z.enum(TOPICS) }))
      .min(1)
      .max(800),
    answering: z.boolean(),
  }),
});
const publishOutput = z.strictObject({ added: z.number().int() });
type Review = z.infer<typeof publishInput>['review'];

const ownerOf = ({ targets }: Review): Slug => targets[0] as Slug;
const countOf = ({ facts }: Review): string => `${facts.length} ${facts.length === 1 ? 'fact' : 'facts'}`;
async function whoOf({ targets }: Review, check?: ApprovalCheck): Promise<string> {
  const nameOf = await receptionistNames(check, targets);
  return listed([...new Set<string>(targets)].map(nameOf));
}
const spoken = ({ facts }: Review): string[] =>
  facts.map(({ title, text }) => `${JSON.stringify(title)}: ${JSON.stringify(text)}`);

export const knowledgePublishOperation: Operation<typeof publishInput, typeof publishOutput> = {
  name: 'knowledge.publish',
  description:
    'Make exactly these facts sayable by the named receptionists, after a person read them word for word; with answering each is made able to answer. Over the API and MCP it creates a pending approval. For facts in the checked list of a receptionist, use knowledge.facts.share.',
  input: publishInput,
  output: publishOutput,
  surfaces,
  installWide: true,
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'always: callers may hear the facts',
  approvalSummary: async ({ review }, check) =>
    `Let callers hear ${countOf(review)} from ${await whoOf(review, check)}${review.answering ? ', and switch on answering' : ''}`,
  precheck: async (check, { review }) => {
    await chosenReaders(check, ownerOf(review), review.targets, review.answering);
    return undefined;
  },
  approvalDetails: async ({ review }, check) => [
    ...spoken(review),
    ...readerLines(
      await chosenReaders(check, ownerOf(review), review.targets, review.answering),
      review.answering,
      await receptionistNames(check, review.targets),
    ),
  ],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ review }) =>
      `Let callers hear ${countOf(review)} from ${listed([...new Set<string>(review.targets)])}.${review.answering ? ' Switch on answering for each.' : ''}`,
    preview: async (_ctx, { review }) => spoken(review).join('\n'),
  },
  async handler(ctx, { review }) {
    requireTerminalApproval(ctx, 'Letting callers hear facts');
    const owner = ownerOf(review);
    const readers = await chosenReaders(ctx, owner, review.targets, review.answering);
    for (const { reader } of readers) {
      if (reader.whyNot === undefined) await grantPublicFacts(ctx, reader);
      if (review.answering && !(await switchOnAnswering(ctx, reader.slug))) {
        throw new OperationError(`Answering could not be switched on for ${reader.slug}; no fact was shared yet.`);
      }
    }
    const added = await withKnowledge(ctx, owner, async (knowledge) => {
      const before = (await knowledge.listEntries({})).filter((entry) => entry.public).length;
      await knowledge.publishFacts(
        review.facts.map(({ title, text, topic }) => ({
          entryId: null,
          kind: topic === 'question' ? 'faq' : topic === 'offer' ? 'offer' : 'info',
          title,
          body: text,
        })),
      );
      return (await knowledge.listEntries({})).filter((entry) => entry.public).length - before;
    });
    return { added };
  },
};

export const KNOWLEDGE_SCAN_OPERATIONS = [knowledgeScanOperation, knowledgePublishOperation] as const;
