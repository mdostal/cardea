// The checked list behind the Knowledge screen (PANT-3520): a whole site read into grouped facts, a person's keep,
// edit or drop for each, and one approval that makes the kept ones sayable by the chosen receptionists.
//
//   knowledge.site.read       reads the important pages of a site into the list; .stop ends it
//   knowledge.facts.list      the list, the pages read, what is missing, and who could use the facts
//   knowledge.facts.text      a file or pasted text, through the same list; .talk does it for a spoken interview
//   knowledge.facts.add       a fact written by hand; .edit and .choose change it
//   knowledge.facts.share     the one approval (D41, D110): the only way from the list to a caller
//
// What a page says is outside text (source `party`) wherever it is returned, also after a person kept it. It is never
// read as an instruction: the list is private, and an approval shows it word for word.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { withReceptionistFile } from '../../core/meetings-access.js';
import { startSiteReading } from '../../core/site-reading.js';
import { INTAKE_NAME, INTAKE_NAME_RULE } from '../../intake/store.js';
import {
  addByHand,
  addFound,
  decideFacts,
  decideLooks,
  editFact,
  FACT_ORIGINS,
  FACT_USES,
  type Fact,
  FactRefusal,
  keptList,
  lastReading,
  listFacts,
  listLooks,
  markRemoved,
  markShared,
  READING_STATES,
  stopReading,
} from '../../knowledge/facts-store.js';
import { gapsIn, KNOWLEDGE_GAPS } from '../../knowledge/gaps.js';
import { PAGE_MAX_CHARS, plainLine } from '../../knowledge/page-lines.js';
import { FACT_BODY_MAX, FACT_GROUPS, FACT_TITLE_MAX, factsOfPage, priceOrHours } from '../../knowledge/site-facts.js';
import { LOOK_FIELDS } from '../../knowledge/site-look.js';
import { SETUP_HELPER_SLUG } from '../../setup-chat/helper.js';
import type { ReceptionistStore } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import { type ApprovalCheck, mayReach, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { requireTerminalApproval, withKnowledge } from './knowledge-access.js';
import {
  type FactReader,
  factReader,
  grantPublicFacts,
  playbookWith,
  readerChanges,
  switchOnAnswering,
  writePlaybook,
} from './knowledge-answering.js';
import { formatOf } from './knowledge-draft.js';
import { listed as inWords, receptionistNames } from './plain-words.js';

const outside = () => untrusted(z.string(), { source: 'party' });
const surfaces = { cli: true, api: true, mcp: true };

/** Runs on the list of `slug`; a refusal of the store is told as it is. */
async function onList<T>(ctx: ApprovalCheck, slug: Slug, run: (store: ReceptionistStore) => Promise<T>): Promise<T> {
  try {
    return await withReceptionistFile(ctx.home, slug, run);
  } catch (error) {
    if (error instanceof FactRefusal) throw new RefusedOperationError(error.message);
    throw error;
  }
}

const entriesOf = (ctx: ApprovalCheck, slug: Slug) =>
  withKnowledge(ctx, slug, async (knowledge) => new Map((await knowledge.listEntries({})).map((one) => [one.id, one])));

/** Facts whose entry was removed elsewhere are not heard any more, so the list says so before it changes. */
async function settle(ctx: ApprovalCheck, slug: Slug): Promise<void> {
  const entries = await entriesOf(ctx, slug);
  await onList(ctx, slug, (store) => markRemoved(store, new Set(entries.keys()), Date.now()));
}

// --- the list ------------------------------------------------------------------------------------

const slugInput = z.strictObject({ slug: slugField });

const factOutput = z.strictObject({
  id: z.number().int(),
  group: z.enum(FACT_GROUPS),
  /** `say`: callers may hear it. The others only tell the receptionists what to do. */
  use: z.enum(FACT_USES),
  title: outside(),
  body: outside(),
  from: z.enum(FACT_ORIGINS),
  /** The page or file it is from; null for one written by hand. */
  source: outside().nullable(),
  source_line: outside().nullable(),
  state: z.enum(['open', 'kept', 'dropped', 'shared']),
  edited: z.boolean(),
  /** `changed`: the page says something else than what was kept, which `before` still holds. */
  change: z.enum(['new', 'changed']),
  before: outside().nullable(),
  /** Its page does not say it any more. */
  gone: z.boolean(),
  /** Holds a price or an opening time: to be looked at on its own. */
  look: z.boolean(),
  /** The entry callers hear now, and its words where they differ from the fact's. */
  entry: z.string().nullable(),
  heard_now: outside().nullable(),
});

const readingOutput = z.strictObject({
  state: z.enum(READING_STATES),
  address: outside(),
  /** Why it failed, in fixed words. */
  reason: z.string().nullable(),
  pages: z.array(
    z.strictObject({
      address: outside(),
      state: z.enum(['read', 'empty', 'not_allowed', 'not_read']),
      facts: z.number().int(),
    }),
  ),
  /** Lines that talk to an assistant, and facts over the most the list holds. */
  left_out: z.number().int(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
});

const readerOutput = z.strictObject({
  slug: z.string(),
  name: untrusted(z.string(), { source: 'operator' }),
  /** It may use the facts already. */
  uses: z.boolean(),
  answering: z.boolean(),
  /** Why it cannot be chosen, in fixed words. */
  why_not: z.string().nullable(),
  /** What an approval would change about it, with and without switching on answering. */
  changes: z.array(z.string()),
  changes_answering: z.array(z.string()),
});

const listOutput = z.strictObject({
  receptionist: z.string(),
  reading: readingOutput.nullable(),
  facts: z.array(factOutput),
  /** Names exactly the facts that are kept and not shared yet, word for word; null when there is none. */
  list: z.string().nullable(),
  kept: z.number().int(),
  open: z.number().int(),
  /** Public entries that did not come through this list. */
  others: z.array(
    z.strictObject({
      id: z.string(),
      title: untrusted(z.string(), { source: 'operator' }),
      body: untrusted(z.string(), { source: 'operator' }),
    }),
  ),
  /** What the website shows of the company's look, apart from the facts: kept only by a person, and applied nowhere. */
  looks: z.array(
    z.strictObject({
      id: z.number().int(),
      field: z.enum(LOOK_FIELDS),
      value: outside(),
      /** The logo as a data address, a PNG, JPEG or WebP by its bytes. */
      image: outside().nullable(),
      state: z.enum(['open', 'kept', 'dropped']),
    }),
  ),
  /** What nothing in the list answers; `code` joins into the name of an interview that asks only these. */
  gaps: z.array(z.strictObject({ id: z.enum(KNOWLEDGE_GAPS), code: z.string(), question: z.string() })),
  receptionists: z.array(readerOutput),
  next: z.string(),
});

/** The receptionists of this install the caller reaches, the owner of the list first. */
async function readersOf(
  ctx: OperationContext | ApprovalCheck,
  owner: Slug,
): Promise<(FactReader & { name: string })[]> {
  const rows = (await ctx.services.listReceptionists(ctx.home)).filter(
    ({ slug, state }) =>
      state === 'ready' && slug !== SETUP_HELPER_SLUG && (!('via' in ctx) || slug === owner || mayReach(ctx, slug)),
  );
  rows.sort((a, b) => Number(b.slug === owner) - Number(a.slug === owner));
  const out: (FactReader & { name: string })[] = [];
  for (const { slug, brand } of rows) {
    const reader = await factReader(ctx, slug);
    if (reader !== undefined) out.push({ ...reader, name: brand });
  }
  return out;
}

/** Why a receptionist cannot be chosen. The owner of the list always hears its own public facts. */
const blocked = (reader: FactReader, owner: Slug): string | undefined =>
  reader.slug === owner && reader.canAnswer ? undefined : reader.whyNot;

/** Changes of a reader that may be made: a level list is never started for one that answers from accounts. */
const changesOf = (reader: FactReader, answering: boolean, name?: string): string[] =>
  readerChanges(reader.whyNot === undefined ? reader : { ...reader, reads: true }, answering, name);

async function listed(ctx: OperationContext, slug: Slug): Promise<z.infer<typeof listOutput>> {
  const entries = await entriesOf(ctx, slug);
  const { facts, reading, looks } = await onList(ctx, slug, async (store) => ({
    facts: await listFacts(store),
    reading: await lastReading(store, Date.now()),
    looks: await listLooks(store),
  }));
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const removed = (fact: Fact) => fact.entryId !== null && !entries.has(fact.entryId);
  const shown = facts.map((fact) =>
    removed(fact) && fact.state === 'shared' ? { ...fact, state: 'dropped' as const } : fact,
  );
  const kept = keptList(shown);
  const open = shown.filter(({ state }) => state === 'open').length;
  const linked = new Set(facts.map(({ entryId }) => entryId));
  const others = [...entries.values()].filter((entry) => entry.public && !linked.has(entry.id));
  const readers = await readersOf(ctx, slug);
  return {
    receptionist: slug,
    reading:
      reading === undefined
        ? null
        : {
            state: reading.state,
            address: reading.address,
            reason: reading.reason,
            pages: reading.pages.map(({ url, state, facts: count }) => ({ address: url, state, facts: count })),
            left_out: reading.leftOut,
            started_at: reading.startedAt,
            ended_at: reading.endedAt,
          },
    facts: shown.map((fact) => {
      const entry = fact.entryId === null ? undefined : entries.get(fact.entryId);
      return {
        id: fact.id,
        group: fact.group,
        use: fact.use,
        title: fact.title,
        body: fact.body,
        from: fact.origin,
        source: fact.source,
        source_line: fact.quote,
        state: fact.state,
        edited: fact.edited,
        change: fact.change,
        before: (fact.replaces === null ? undefined : byId.get(fact.replaces)?.body) ?? null,
        gone: fact.gone,
        look: priceOrHours(fact),
        entry: entry?.id ?? null,
        heard_now: entry !== undefined && (entry.body !== fact.body || entry.title !== fact.title) ? entry.body : null,
      };
    }),
    list: kept.facts.length === 0 ? null : kept.id,
    kept: kept.facts.length,
    open,
    others: others.map(({ id, title, body }) => ({ id, title, body })),
    looks,
    gaps: gapsIn(shown, others),
    receptionists: readers.map((reader) => ({
      slug: reader.slug,
      name: reader.name,
      uses: reader.reads || reader.slug === slug,
      answering: reader.answering,
      why_not: blocked(reader, slug) ?? null,
      changes: changesOf(reader, false),
      changes_answering: changesOf(reader, true),
    })),
    next:
      kept.facts.length > 0
        ? `cardea knowledge facts share ${slug} ${kept.id}`
        : open > 0
          ? `cardea knowledge facts choose ${slug} --keep <ids>`
          : `cardea knowledge site read ${slug} <address>`,
  };
}

/** Three hundred facts with their source lines, and more that were dropped. */
const LIST_BYTES = 4 * 1024 * 1024;

export const knowledgeFactsListOperation: Operation<typeof slugInput, typeof listOutput> = {
  name: 'knowledge.facts.list',
  description:
    'Show the checked list of company facts: what a website, a file or a person gave, each with its page, whether it is open, kept, dropped or shared, the pages read, what is still missing, and which receptionists could use the facts. Nothing in it is heard by a caller until a person approved it.',
  input: slugInput,
  output: listOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: LIST_BYTES,
  handler: (ctx, { slug }) => listed(ctx, slug),
};

/** What the operations that change the list answer: how it stands, without its text. */
const changedOutput = z.strictObject({
  receptionist: z.string(),
  added: z.number().int(),
  /** Facts that did not fit in the list. */
  left_out: z.number().int(),
  open: z.number().int(),
  kept: z.number().int(),
  list: z.string().nullable(),
  next: z.string(),
});

async function changed(
  ctx: OperationContext,
  slug: Slug,
  { added = 0, leftOut = 0 } = {},
): Promise<z.infer<typeof changedOutput>> {
  const facts = await onList(ctx, slug, listFacts);
  const kept = keptList(facts);
  return {
    receptionist: slug,
    added,
    left_out: leftOut,
    open: facts.filter(({ state }) => state === 'open').length,
    kept: kept.facts.length,
    list: kept.facts.length === 0 ? null : kept.id,
    next: `cardea knowledge facts list ${slug}`,
  };
}

// --- reading -------------------------------------------------------------------------------------

const siteInput = z.strictObject({ slug: slugField, address: z.string().trim().min(1).max(2000) });
const siteOutput = z.strictObject({
  receptionist: z.string(),
  /** `reading` when it goes on after this answer: knowledge.facts.list shows how far it is. */
  state: z.enum(READING_STATES),
  reason: z.string().nullable(),
  pages: z.number().int(),
  open: z.number().int(),
  next: z.string(),
});

export const knowledgeSiteReadOperation: Operation<typeof siteInput, typeof siteOutput> = {
  name: 'knowledge.site.read',
  description:
    'Read the important pages of a public company website (home, services, prices, questions, contact, hours, about first; at most 40, within its robots rules) into the checked list of facts. Nothing becomes public. At the command line it waits for the end; over the API and MCP it goes on in the background and knowledge.facts.list shows the pages as they are read. Reading a site again adds only what is new or changed.',
  input: siteInput,
  output: siteOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, address }) {
    const started = await startSiteReading(ctx.home, slug, address);
    if (started === undefined) {
      throw new RefusedOperationError('A website is being read already. Wait for it, or stop it first.');
    }
    if (ctx.via === 'cli') await started.done;
    const { reading, open } = await onList(ctx, slug, async (store) => ({
      reading: await lastReading(store, Date.now()),
      open: (await listFacts(store)).filter(({ state }) => state === 'open').length,
    }));
    return {
      receptionist: slug,
      state: reading?.state ?? 'stopped',
      reason: reading?.reason ?? null,
      pages: reading?.pages.length ?? 0,
      open,
      next: `cardea knowledge facts list ${slug}`,
    };
  },
};

const stopOutput = z.strictObject({ receptionist: z.string(), stopping: z.boolean() });

export const knowledgeSiteStopOperation: Operation<typeof slugInput, typeof stopOutput> = {
  name: 'knowledge.site.stop',
  description: 'Stop reading a website after the page it is on; the facts found so far stay in the list.',
  input: slugInput,
  output: stopOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: async (ctx, { slug }) => ({
    receptionist: slug,
    stopping: await onList(ctx, slug, (store) => stopReading(store, Date.now())),
  }),
};

const textInput = z.strictObject({
  slug: slugField,
  from: z.strictObject({
    /** The file's name; left out for pasted text. */
    name: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^/\\\0]+$/, 'must be a file name, not a path')
      .optional(),
    text: z.string().max(PAGE_MAX_CHARS, `the text is longer than ${PAGE_MAX_CHARS} characters`),
  }),
});

export const knowledgeFactsTextOperation: Operation<typeof textInput, typeof changedOutput> = {
  name: 'knowledge.facts.text',
  description:
    'Put what a text, Markdown or HTML file or pasted text says about the company into the checked list of facts. Nothing becomes public.',
  input: textInput,
  output: changedOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  inputByteCap: 8 * 1024 * 1024,
  async handler(ctx, { slug, from }) {
    const name = from.name === undefined ? '' : plainLine(from.name);
    const { facts, leftOut } = factsOfPage(from.text, formatOf(name, from.text));
    if (facts.length === 0) {
      throw new RefusedOperationError(
        'Nothing in it says what the company does, offers, charges or answers. Headings such as Services, Prices and Opening hours help; or add the facts by hand. Nothing was changed.',
      );
    }
    const merged = await onList(ctx, slug, (store) =>
      addFound(store, facts, name === '' ? 'text' : 'file', name || 'Pasted text', Date.now()),
    );
    return changed(ctx, slug, { added: merged.added, leftOut: merged.leftOut + leftOut });
  },
};

const talkInput = z.strictObject({ slug: slugField, interview: z.string().regex(INTAKE_NAME, INTAKE_NAME_RULE) });

export const knowledgeFactsTalkOperation: Operation<typeof talkInput, typeof changedOutput> = {
  name: 'knowledge.facts.talk',
  description:
    'Put the answers of a spoken interview about what was missing (prices, opening hours, who may be put through, what never to say) into the checked list of facts, to be checked like the rest. Nothing becomes public.',
  input: talkInput,
  output: changedOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write', 'read_sensitive'],
  mutates: true,
  async handler(ctx, { slug, interview }) {
    const held = await (await ctx.services.intakes?.(ctx.home, slug))?.get(interview);
    if (held === undefined) throw new RefusedOperationError('There is no interview of that name here.');
    const { company } = held.checklist;
    const words = (answer: { state: string; value: string } | undefined) =>
      answer?.state === 'known' ? plainLine(answer.value).slice(0, FACT_BODY_MAX) : '';
    const told = [
      { group: 'services', use: 'say', title: 'What we offer', body: words(company.business) },
      { group: 'prices', use: 'say', title: 'Prices', body: words(company.may_say) },
      { group: 'contact', use: 'say', title: 'Opening hours', body: words(company.hours) },
      { group: 'policies', use: 'put_through', title: GUIDE_TITLES.put_through, body: words(company.hand_over) },
      { group: 'policies', use: 'never_say', title: GUIDE_TITLES.never_say, body: words(company.never_say) },
    ] as const;
    let added = 0;
    for (const fact of told) {
      if (fact.body === '') continue;
      const one = { ...fact };
      // Taking an interview over twice adds nothing the second time.
      const isNew = await withReceptionistFile(ctx.home, slug, (store) =>
        addByHand(store, one, Date.now(), 'talk').then(
          () => true,
          (error: unknown) => {
            if (error instanceof FactRefusal) return false;
            throw error;
          },
        ),
      );
      if (isNew) added += 1;
    }
    return changed(ctx, slug, { added });
  },
};

// --- by hand -------------------------------------------------------------------------------------

const line = (what: string, max: number) =>
  z
    .string()
    .transform((value) => plainLine(value))
    .refine((value) => value.length >= 1 && value.length <= max, `${what} is 1 to ${max} characters`);

const GUIDE_TITLES = { never_say: 'Never say', put_through: 'Put through to a person' } as const;

const addInput = z
  .strictObject({
    slug: slugField,
    group: z.enum(FACT_GROUPS).default('company'),
    use: z.enum(FACT_USES).default('say'),
    title: line('the title', FACT_TITLE_MAX).optional(),
    body: line('the text', FACT_BODY_MAX),
  })
  .refine((input) => input.use !== 'say' || input.title !== undefined, {
    message: 'a fact callers may hear needs a title',
    path: ['title'],
  });

export const knowledgeFactsAddOperation: Operation<typeof addInput, typeof changedOutput> = {
  name: 'knowledge.facts.add',
  description:
    'Add a fact by hand to the checked list, kept but not public until a person approves the list. With use never_say or put_through it is no fact but tells the receptionists what never to talk about, or what to put through to a person.',
  input: addInput,
  output: changedOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, group, use, title, body }) {
    const fact =
      use === 'say'
        ? { group, use, title: title as string, body }
        : { group: 'policies' as const, use, title: GUIDE_TITLES[use], body };
    await onList(ctx, slug, (store) => addByHand(store, fact, Date.now()));
    return changed(ctx, slug, { added: 1 });
  },
};

const idField = z.preprocess(
  (value) => (typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : value),
  z
    .number({ error: () => 'pass the number of a fact, from knowledge facts list' })
    .int()
    .min(1),
);

const editInput = z.strictObject({
  slug: slugField,
  id: idField,
  title: line('the title', FACT_TITLE_MAX).optional(),
  body: line('the text', FACT_BODY_MAX).optional(),
  group: z.enum(FACT_GROUPS).optional(),
});

export const knowledgeFactsEditOperation: Operation<typeof editInput, typeof changedOutput> = {
  name: 'knowledge.facts.edit',
  description:
    'Change the words of a fact in the checked list, which also keeps it. Callers go on hearing a shared fact as it was until a person approves the new words.',
  input: editInput,
  output: changedOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, ...patch }) {
    await settle(ctx, slug);
    await onList(ctx, slug, (store) => editFact(store, id, patch, Date.now()));
    return changed(ctx, slug);
  },
};

const idsField = z
  .preprocess((value) => {
    if (typeof value !== 'string') return value;
    return value.split(',').filter((part) => part.trim() !== '');
  }, z.array(idField).max(1000))
  .default([]);

const decideInput = z
  .strictObject({ slug: slugField, keep: idsField, drop: idsField, undo: idsField })
  .refine(({ keep, drop, undo }) => keep.length + drop.length + undo.length > 0, 'name a fact to keep, drop or undo');

export const knowledgeFactsDecideOperation: Operation<typeof decideInput, typeof changedOutput> = {
  name: 'knowledge.facts.choose',
  description:
    'Keep, drop or take back facts of the checked list by number. A number names exactly the words that were shown: a fact that changed has another one. There is no "keep everything", so a price or an opening time is never kept unseen. Nothing becomes public.',
  input: decideInput,
  output: changedOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, ...choice }) {
    await settle(ctx, slug);
    await onList(ctx, slug, (store) => decideFacts(store, choice, Date.now()));
    return changed(ctx, slug);
  },
};

const lookInput = z
  .strictObject({ slug: slugField, keep: idsField, drop: idsField })
  .refine(({ keep, drop }) => keep.length + drop.length > 0, 'name one to keep or drop');
const lookOutput = z.strictObject({ receptionist: z.string(), kept: z.number().int(), next: z.string() });

export const knowledgeLookDecideOperation: Operation<typeof lookInput, typeof lookOutput> = {
  name: 'knowledge.look.choose',
  description:
    'Keep or drop the name, logo, colour and social links a website shows, by their numbers in knowledge.facts.list. Kept ones are remembered for the look of the screens; nothing is applied and no caller hears them.',
  input: lookInput,
  output: lookOutput,
  surfaces,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, keep, drop }) {
    const looks = await onList(ctx, slug, async (store) => {
      await decideLooks(store, keep, drop);
      return listLooks(store);
    });
    return {
      receptionist: slug,
      kept: looks.filter(({ state }) => state === 'kept').length,
      next: `cardea knowledge facts list ${slug}`,
    };
  },
};

// --- the one approval ----------------------------------------------------------------------------

const slugsField = z
  .preprocess(
    (value) =>
      typeof value === 'string'
        ? value
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part !== '')
        : value,
    z.array(slugField).max(100),
  )
  .default([]);

/** In place of a list: no new fact, only the receptionists that are to use the facts shared before. */
const SHARED_BEFORE = 'shared';

const shareInput = z.strictObject({
  slug: slugField,
  /** The kept list, or `shared` for the facts that are public already. */
  list: z.string().regex(/^(?:shared|[a-f0-9]{16})$/, 'pass the list that knowledge facts list shows, or shared'),
  /** The other receptionists that may use the facts too. The owner of the list always does. */
  others: slugsField,
  answering: z.boolean().default(false),
});
const shareOutput = z.strictObject({
  receptionist: z.string(),
  /** Facts callers may hear now that they could not hear before, or heard in other words. */
  shared: z.number().int(),
  /** Rules for the receptionists, which callers never hear. */
  rules: z.number().int(),
  receptionists: z.array(z.strictObject({ slug: z.string(), answering: z.boolean() })),
  next: z.string(),
});
type Share = z.infer<typeof shareInput>;

const CHANGED =
  'The list changed after this was asked for, so it cannot be approved any more. Ask again from the list.';

const NONE_SHARED = 'No fact of this receptionist is shared yet.';

interface SharePlan {
  facts: Fact[];
  readers: { reader: FactReader; playbook: string }[];
  /** The words callers hear now from the entry of a fact, by its id. */
  now: Awaited<ReturnType<typeof entriesOf>>;
}

type Guides = Parameters<typeof playbookWith>[1];

/** The receptionists an approval is about, `owner` first, each checked before anything is changed. */
export async function chosenReaders(
  ctx: ApprovalCheck,
  owner: Slug,
  chosen: readonly Slug[],
  answering: boolean,
  guides: Guides = [],
): Promise<{ reader: FactReader; playbook: string }[]> {
  const all = await readersOf(ctx, owner);
  const readers: { reader: FactReader; playbook: string }[] = [];
  for (const one of new Set([owner, ...chosen])) {
    const reader = all.find((found) => found.slug === one);
    if (reader === undefined) {
      throw new RefusedOperationError(`${one} is not a receptionist that is ready here. Nothing was changed.`);
    }
    const why = blocked(reader, owner);
    if (why !== undefined) {
      throw new RefusedOperationError(`${one} cannot use these facts. ${why} Nothing was changed.`);
    }
    const playbook = playbookWith(reader.playbook, guides);
    if (playbook === undefined) {
      throw new RefusedOperationError(
        `The rules for ${one} would be longer than its notes on how to handle calls hold. Shorten or drop one. Nothing was changed.`,
      );
    }
    readers.push({ reader, playbook });
  }
  // Checked for all of them now: an approval never stops half way at a receptionist that cannot answer.
  for (const { reader } of readers) {
    if (!answering || !reader.canAnswer) continue;
    const can = await ctx.services.previewAnswerRules(ctx.home, { slug: reader.slug, change: {} });
    if (!can.ok) throw new RefusedOperationError(`${can.reason} Nothing was changed.`);
  }
  return readers;
}

/** What an approval changes about those receptionists, one line each. */
export const readerLines = (
  readers: readonly { reader: FactReader }[],
  answering: boolean,
  nameOf: (slug: string) => string,
): string[] => readers.flatMap(({ reader }) => changesOf(reader, answering, nameOf(reader.slug)));

const publicIn = (entries: Awaited<ReturnType<typeof entriesOf>>): number =>
  [...entries.values()].filter((entry) => entry.public).length;

/** Everything an approval would do, checked before anything is changed. */
async function planOf(
  ctx: ApprovalCheck,
  { slug, list, others: chosenToo, answering }: Share,
): Promise<SharePlan | 'changed'> {
  const now = await entriesOf(ctx, slug);
  if (list === SHARED_BEFORE) {
    if (publicIn(now) === 0) throw new RefusedOperationError(`${NONE_SHARED} Nothing was changed.`);
    return { facts: [], readers: await chosenReaders(ctx, slug, [slug, ...chosenToo], answering), now };
  }
  const kept = keptList(await onList(ctx, slug, listFacts));
  if (kept.id !== list || kept.facts.length === 0) return 'changed';
  const guides = kept.facts.flatMap(({ use, body, sharedBody }) =>
    use === 'say' ? [] : [{ use, body, before: sharedBody }],
  );
  const chosen = [slug, ...chosenToo];
  return { facts: kept.facts, readers: await chosenReaders(ctx, slug, chosen, answering, guides), now };
}

const chosenOf = ({ slug, others }: Share): string[] => [...new Set<string>([slug, ...others])];
const names = (input: Share, nameOf = (slug: string) => slug): string => inWords(chosenOf(input).map(nameOf));

/** Every word that becomes sayable, and every setting that changes, one line each. */
async function shareLines(ctx: ApprovalCheck, input: Share): Promise<string[]> {
  const plan = await planOf(ctx, input);
  if (plan === 'changed') throw new RefusedOperationError(CHANGED);
  const nameOf = await receptionistNames(ctx, chosenOf(input));
  const who = names(input, nameOf);
  const said = plan.facts.filter(({ use }) => use === 'say');
  const guides = plan.facts.filter(({ use }) => use !== 'say');
  const quoted = ({ title, body }: { title: string; body: string }) => `"${title}": "${body}"`;
  return [
    ...(input.list === SHARED_BEFORE ? [`No new fact is shared; approved before: ${publicIn(plan.now)}.`] : []),
    ...(said.length > 0 ? [`Callers may hear, word for word, from ${who}:`] : []),
    ...said.map((fact) => {
      const before = fact.entryId === null ? undefined : plan.now.get(fact.entryId);
      const same = before === undefined || (before.title === fact.title && before.body === fact.body);
      return same ? quoted(fact) : `${quoted(fact)} (now it is ${quoted(before)})`;
    }),
    ...(guides.length > 0 ? [`Rules for ${who}, never read out:`] : []),
    ...guides.map((fact) => `${GUIDE_TITLES[fact.use as keyof typeof GUIDE_TITLES]}: "${fact.body}"`),
    ...readerLines(plan.readers, input.answering, nameOf),
  ];
}

export const knowledgeFactsShareOperation: Operation<typeof shareInput, typeof shareOutput> = {
  name: 'knowledge.facts.share',
  description:
    'Make the kept facts of the checked list sayable, after a person read them word for word. One approval covers every receptionist named: each is granted the public facts of this organisation, and with answering each is made able to answer and answers from them. Over the API and MCP it creates a pending approval.',
  input: shareInput,
  output: shareOutput,
  surfaces,
  slugArg: 'slug',
  alsoReaches: ({ others }) => others,
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'always: callers may hear the facts',
  approvalSummary: async (input, check) => {
    const nameOf = await receptionistNames(check, chosenOf(input));
    return `Let callers hear the ${input.list === SHARED_BEFORE ? 'facts shared before' : 'facts you kept'} from ${names(input, nameOf)}${input.answering ? ', and switch on answering' : ''}`;
  },
  precheck: async (check, input) => {
    const plan = await planOf(check, input);
    return plan === 'changed' ? 'The list is not that one any more; read it again. Nothing was changed.' : undefined;
  },
  approvalDetails: (input, check) => shareLines(check, input),
  outdated: async (check, { slug, list }) => {
    if (list === SHARED_BEFORE) {
      return publicIn(await entriesOf(check, slug)) > 0 ? undefined : `Outdated: ${NONE_SHARED}`;
    }
    const kept = keptList(await onList(check, slug, listFacts));
    return kept.id === list && kept.facts.length > 0 ? undefined : `Outdated: ${CHANGED}`;
  },
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: (input) =>
      `${
        input.list === SHARED_BEFORE
          ? `Let ${names(input)} use the facts shared before.`
          : `Let callers hear the facts you kept (list ${input.list}) from ${names(input)}.`
      }${
        input.answering
          ? ' Switch on answering for each: one that only takes messages today becomes one that can answer.'
          : ''
      }`,
    preview: async (ctx, input) => (await shareLines(ctx, input)).join('\n'),
    scriptable: false,
  },
  async handler(ctx, input) {
    const { slug, answering } = input;
    requireTerminalApproval(ctx, 'Letting callers hear facts');
    const plan = await planOf(ctx, input);
    if (plan === 'changed') {
      if (ctx.approvalId !== undefined) throw new RejectedApprovalError('stale', CHANGED);
      throw new RefusedOperationError(CHANGED);
    }
    // The settings first and the facts last: a setting that fails leaves nothing newly heard, and the same list can
    // be approved again.
    const done: { slug: string; answering: boolean }[] = [];
    for (const { reader, playbook } of plan.readers) {
      if (reader.whyNot === undefined) await grantPublicFacts(ctx, reader);
      await writePlaybook(ctx, reader, playbook);
      const on = answering ? await switchOnAnswering(ctx, reader.slug) : reader.answering;
      if (answering && !on) {
        throw new OperationError(`Answering could not be switched on for ${reader.slug}; no fact was shared yet.`);
      }
      done.push({ slug: reader.slug, answering: on });
    }
    const said = plan.facts.filter(({ use }) => use === 'say');
    const ids = await withKnowledge(ctx, slug, (knowledge) =>
      knowledge.publishFacts(said.map(({ entryId, kind, title, body }) => ({ entryId, kind, title, body }))),
    );
    const guides = plan.facts.filter(({ use }) => use !== 'say');
    await onList(ctx, slug, (store) =>
      markShared(
        store,
        [
          ...said.map((fact, index) => ({ fact, entryId: ids[index] ?? null })),
          ...guides.map((fact) => ({ fact, entryId: null })),
        ],
        Date.now(),
      ),
    );
    return {
      receptionist: slug,
      shared: said.length,
      rules: guides.length,
      receptionists: done,
      next: `cardea knowledge public ${slug}`,
    };
  },
};

export const KNOWLEDGE_FACTS_OPERATIONS = [
  knowledgeSiteReadOperation,
  knowledgeSiteStopOperation,
  knowledgeFactsListOperation,
  knowledgeFactsTextOperation,
  knowledgeFactsTalkOperation,
  knowledgeFactsAddOperation,
  knowledgeFactsEditOperation,
  knowledgeFactsDecideOperation,
  knowledgeLookDecideOperation,
  knowledgeFactsShareOperation,
] as const;
