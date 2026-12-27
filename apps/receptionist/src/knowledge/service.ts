// Operator knowledge and contacts (M5-K, plan sections 4.5, 4.11-4.13). Knowledge entries (offers,
// FAQs, info and policies, with the `experience` and `network` statement tags) always live in the
// receptionist's own built-in store, whatever memory adapter is selected; a public entry is also
// mirrored as a `PublicEntry` record, which is the only knowledge a caller can hear. Contacts live
// in the selected adapter's knowledge graph and are always private; an adapter with no graph is a
// plain refusal naming it. Every write is stamped `operator` through `graph('operator')`.
import { createHash } from 'node:crypto';
import type { KnowledgeGraph, KnowledgeKey, KnowledgeNode, MemoryCapability, MemoryWriter } from '@cardea/conversation';
import { z } from 'zod';
import { defaults, type KnowledgeLevel, levelId } from './catalogue.js';
import { type ContactLookupKind, contactIdFor } from './contact-id.js';
import { type ContactImportOptions, type ContactImportReport, runContactImport } from './contact-import/import.js';
import { type DraftEntry, type KnowledgeDraft, knowledgeDraftSchema } from './draft.js';
import { OPERATOR_RELATION_VALUES, type OperatorRelationValue } from './kinds.js';

/** The kinds of operator knowledge entry. Only `offer`, `faq` and `info` can be public. */
export const ENTRY_KINDS = ['offer', 'faq', 'info', 'policy'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
/** The kinds a caller can hear; a `policy` steers the receptionist and is never read out. */
export const PUBLIC_ENTRY_KINDS: readonly EntryKind[] = ['offer', 'faq', 'info'];

/** The documented tags of the two statement types (both are `info` entries). */
export const STATEMENT_TAGS = ['experience', 'network'] as const;

export const ENTRY_ID_PATTERN = /^[a-z0-9-]{1,60}$/;
export const TAG_PATTERN = /^[a-z0-9-]{1,24}$/;
export const MAX_TAGS = 8;
export const ENTRY_TITLE_MAX = 200;
export const ENTRY_BODY_MAX = 4000;
/** The most entries one import file may hold. */
export const IMPORT_MAX_ENTRIES = 500;
/** The largest import file, in characters. */
export const IMPORT_MAX_CHARS = 2_000_000;

/** Graph node ids of entries carry this prefix, so they can never collide with contact nodes. */
const NODE_PREFIX = 'kn-';
/** The node every `relates_to_operator` edge points at; never listed as a contact. */
export const OPERATOR_NODE_ID = 'operator-self';

export const entryIdSchema = z.string().regex(ENTRY_ID_PATTERN, 'must be 1 to 60 lowercase letters, digits or hyphens');
export const tagSchema = z.string().regex(TAG_PATTERN, 'must be 1 to 24 lowercase letters, digits or hyphens');
export const tagsSchema = z.array(tagSchema).max(MAX_TAGS, `at most ${MAX_TAGS} tags`);
export const entryTitleSchema = z.string().trim().min(1).max(ENTRY_TITLE_MAX);
export const entryBodySchema = z.string().trim().min(1).max(ENTRY_BODY_MAX);

/** One entry as the operations return it. */
export interface KnowledgeEntry {
  readonly id: string;
  readonly kind: EntryKind;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly public: boolean;
  readonly level: string;
  readonly contact_id?: string;
  readonly provenance: string;
  /** The file name of the import that wrote it, or null when typed by the operator. */
  readonly import_file: string | null;
  readonly updated_at: string;
}

export interface EntryInput {
  readonly level?: string | undefined;
  readonly contact_id?: string | undefined;
  readonly id?: string | undefined;
  readonly kind: EntryKind;
  readonly title: string;
  readonly body: string;
  readonly tags?: readonly string[] | undefined;
  readonly public?: boolean | undefined;
}

export interface EntryPatch {
  readonly kind?: EntryKind | undefined;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly public?: boolean | undefined;
}

/** A refusal with a plain sentence the operator can act on; nothing was written. */
export class KnowledgeRefusal extends Error {
  override readonly name = 'KnowledgeRefusal';
}

/** What a caller could hear from a public entry: the text the approval shows, word for word. */
export function hearableText(entry: { kind: string; title: string; body: string }): string {
  return `[${entry.kind}] ${entry.title}\n${entry.body}`;
}

/** Derives an entry id from its title when the operator gave none. */
export function entryIdFromTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  if (base.length > 0) return base;
  return `entry-${createHash('sha256').update(title, 'utf8').digest('hex').slice(0, 8)}`;
}

function isEntryKind(kind: string): kind is EntryKind {
  return (ENTRY_KINDS as readonly string[]).includes(kind);
}

function splitTags(raw: unknown): string[] {
  return typeof raw === 'string' && raw.length > 0 ? raw.split(',') : [];
}

function toEntry(node: KnowledgeNode): KnowledgeEntry {
  const importFile = node.props.import_file;
  return {
    id: node.id.slice(NODE_PREFIX.length),
    kind: node.kind as EntryKind,
    title: node.title,
    body: node.body ?? '',
    tags: splitTags(node.props.tags),
    level:
      typeof node.props.level === 'string' ? node.props.level : node.visibility === 'public' ? 'public' : 'private',
    ...(node.contactId ? { contact_id: node.contactId } : {}),
    public: node.visibility === 'public',
    provenance: node.provenance,
    import_file: typeof importFile === 'string' ? importFile : null,
    updated_at: node.updated_at,
  };
}

function checkPublicKind(kind: EntryKind, isPublic: boolean): void {
  if (isPublic && !PUBLIC_ENTRY_KINDS.includes(kind)) {
    throw new KnowledgeRefusal(
      `A ${kind} entry cannot be public: callers hear only offers, FAQs and info. Nothing was changed.`,
    );
  }
}

// --- import file -----------------------------------------------------------------------------

const importEntrySchema = z.strictObject({
  id: entryIdSchema,
  kind: z.enum(ENTRY_KINDS),
  title: entryTitleSchema,
  body: entryBodySchema,
  tags: tagsSchema.optional(),
  public: z.boolean().optional(),
  level: levelId.optional(),
  contact_id: z
    .string()
    .regex(/^ct_[a-f0-9]{24}$/)
    .optional(),
});
export type ImportEntry = z.infer<typeof importEntrySchema>;

const importFileSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(z.unknown()).max(IMPORT_MAX_ENTRIES, `at most ${IMPORT_MAX_ENTRIES} entries`),
});

/** Why an import file was refused, naming the entry and the field. */
export class ImportFileError extends KnowledgeRefusal {}

function fieldOf(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') return issue.keys.join(', ');
  return issue.path.length > 0 ? issue.path.map(String).join('.') : '(entry)';
}

/**
 * Validates a whole import document, already parsed by the strict YAML loader, before anything is
 * written. Throws an `ImportFileError` naming the entry (by number and id) and the field.
 */
export function validateImportDocument(document: unknown, file: string): ImportEntry[] {
  const top = importFileSchema.safeParse(document);
  if (!top.success) {
    const issue = top.error.issues[0];
    const field = issue === undefined ? '(file)' : fieldOf(issue);
    throw new ImportFileError(
      `${file}: ${field}: ${issue?.message ?? 'invalid'}. The file must be "version: 1" and a list of entries. Nothing was imported.`,
    );
  }
  const seen = new Map<string, number>();
  const entries: ImportEntry[] = [];
  top.data.entries.forEach((raw, index) => {
    const id =
      raw !== null && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id
        : undefined;
    const name = `entry ${index + 1}${id === undefined ? '' : ` (${JSON.stringify(id)})`}`;
    const parsed = importEntrySchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue === undefined ? '(entry)' : fieldOf(issue);
      const what = issue?.code === 'unrecognized_keys' ? 'is not a known field' : (issue?.message ?? 'invalid');
      throw new ImportFileError(`${file}: ${name}: ${field}: ${what}. Nothing was imported.`);
    }
    const first = seen.get(parsed.data.id);
    if (first !== undefined) {
      throw new ImportFileError(`${file}: ${name}: id: duplicates entry ${first}. Nothing was imported.`);
    }
    seen.set(parsed.data.id, index + 1);
    if (parsed.data.public === true && !PUBLIC_ENTRY_KINDS.includes(parsed.data.kind)) {
      throw new ImportFileError(
        `${file}: ${name}: public: a ${parsed.data.kind} entry cannot be public. Nothing was imported.`,
      );
    }
    entries.push(parsed.data);
  });
  return entries;
}

export interface ImportPlan {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly unchanged: readonly string[];
  readonly removed: readonly string[];
  /** Entries this import makes public that were not public before: these need approval. */
  readonly made_public: readonly string[];
}

// --- contacts --------------------------------------------------------------------------------

export const CONTACT_KINDS = ['person', 'organization'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const LINK_RELATIONS = ['works_at', 'relates_to_operator'] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];

export interface ContactKeysInput {
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  readonly domain?: string | undefined;
}

export interface ContactRelation {
  readonly rel: LinkRelation;
  /** `relates_to_operator` value, or the organization's name for `works_at`. */
  readonly value: string;
  readonly valid_from: string | null;
  readonly valid_to: string | null;
  /** `ended` once valid_to has passed, `future` before valid_from, else `current`. */
  readonly status: 'current' | 'ended' | 'future';
}

export interface Contact {
  readonly kind: ContactKind;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly domain: string | null;
  readonly relations: readonly ContactRelation[];
}

/** The person or organization a contacts operation names: never a raw id. */
export interface ContactRef {
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  readonly domain?: string | undefined;
  readonly name?: string | undefined;
}

function windowStatus(from: string | null, to: string | null, now: Date): ContactRelation['status'] {
  if (to !== null && Date.parse(to) < now.getTime()) return 'ended';
  if (from !== null && Date.parse(from) > now.getTime()) return 'future';
  return 'current';
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// --- the service -----------------------------------------------------------------------------

export interface KnowledgeServiceDeps {
  readonly levels?: readonly KnowledgeLevel[];
  readonly syncPublic?: () => Promise<void>;
  /** The receptionist's own built-in memory: entries always go here. */
  readonly builtin: MemoryCapability;
  /** Removes a public mirror record from the built-in store (the contract has no delete). */
  readonly dropPublicRecord: (key: string) => Promise<void>;
  /**
   * Where the one draft list of the receptionist waits for its person (PANT-3284). It is no entry and no
   * node of the graph, so nothing a conversation reads from can find it. Absent, nothing can be drafted.
   */
  readonly draft?: { read(): Promise<string | undefined>; write(text: string): Promise<void>; clear(): Promise<void> };
  /** The selected memory adapter, for contacts; `memory` is absent when it could not open. */
  readonly contacts: { readonly adapterId: string; readonly memory?: MemoryCapability; readonly reason?: string };
  /** The receptionist's contact salt, for `contactIdFor`. */
  readonly contactSalt: string;
  /** Runs a contact import inside one transaction when the selected contacts adapter supports it. */
  readonly withImportTransaction?: <T>(fn: (graph: KnowledgeGraph) => Promise<T>) => Promise<T>;
  readonly now?: () => Date;
}

export interface KnowledgeService {
  addEntry(input: EntryInput): Promise<KnowledgeEntry>;
  updateEntry(id: string, patch: EntryPatch): Promise<KnowledgeEntry>;
  getEntry(id: string): Promise<KnowledgeEntry | undefined>;
  listEntries(filter?: { kind?: EntryKind; tag?: string; public?: boolean }): Promise<KnowledgeEntry[]>;
  searchEntries(query: string, limit?: number): Promise<KnowledgeEntry[]>;
  removeEntry(id: string): Promise<boolean>;
  /** Works out what an import would change; writes nothing. */
  planImport(file: string, entries: readonly ImportEntry[], prune: boolean): Promise<ImportPlan>;
  /** Applies a validated import; idempotent by id. */
  applyImport(file: string, entries: readonly ImportEntry[], prune: boolean): Promise<ImportPlan>;
  /** The list that waits for approval, each entry with the id of an entry that already has its title. */
  readDraft(): Promise<WaitingDraft | undefined>;
  /** Keeps a new list in place of the one before. Nothing becomes public. */
  saveDraft(draft: KnowledgeDraft): Promise<WaitingDraft>;
  /** Makes the entries of exactly this list public, but for the numbers left out, and clears the list. */
  approveDraft(id: string, except: readonly number[]): Promise<{ added: KnowledgeEntry[]; skipped: number[] }>;
  /**
   * Makes facts a person approved public (PANT-3520), in order, and answers their entry ids: the entry of `entryId` is
   * changed, words that are public already keep their entry, and everything else gets an entry of its own.
   */
  publishFacts(
    facts: readonly { entryId: string | null; kind: EntryKind; title: string; body: string }[],
  ): Promise<string[]>;
  /** The memory adapter contacts go to. */
  readonly contactsAdapter: string;
  addContact(kind: ContactKind, name: string, keys: ContactKeysInput): Promise<{ contact: Contact; created: boolean }>;
  showContact(ref: ContactRef): Promise<Contact | undefined>;
  findContacts(ref: ContactRef): Promise<Contact[]>;
  linkContact(
    person: ContactRef,
    link: {
      rel: LinkRelation;
      value?: OperatorRelationValue | undefined;
      organization?: ContactRef | undefined;
      valid_from?: string | undefined;
      valid_to?: string | undefined;
    },
  ): Promise<Contact>;
  importContacts(opts: ContactImportOptions): Promise<ContactImportReport>;
}

/** A drafted list, with what the receptionist already knows beside it. */
export interface WaitingDraft extends Omit<KnowledgeDraft, 'entries'> {
  readonly entries: readonly (DraftEntry & {
    /** The entry that already has this title; approving adds another one beside it. */
    readonly similar: string | null;
    /** This very text is public already, so approving adds nothing. */
    readonly known: boolean;
  })[];
}

/** One receptionist's knowledge, open until `close()`. */
export type KnowledgeAccess = KnowledgeService & { close(): Promise<void> };

/** Builds the knowledge service over one receptionist's stores. */
export function createKnowledgeService(deps: KnowledgeServiceDeps): KnowledgeService {
  const now = deps.now ?? (() => new Date());
  const builtinGraph = (): KnowledgeGraph => {
    if (deps.builtin.graph === undefined || !deps.builtin.features().graph) {
      throw new KnowledgeRefusal('The built-in store has no knowledge graph in this build.');
    }
    return deps.builtin.graph('operator');
  };
  const nodeId = (id: string): string => `${NODE_PREFIX}${id}`;

  const readEntry = async (id: string): Promise<KnowledgeEntry | undefined> => {
    const node = await builtinGraph().getNode(nodeId(id));
    return node !== undefined && isEntryKind(node.kind) ? toEntry(node) : undefined;
  };

  function placement(input: Pick<EntryInput, 'public' | 'level' | 'contact_id' | 'kind'>) {
    const level = input.level ?? (input.public ? 'public' : 'private');
    const definition = (deps.levels ?? defaults).find((l) => l.id === level);
    if (!definition || (input.public && level !== 'public'))
      throw new KnowledgeRefusal('Unknown or conflicting knowledge level.');
    if (
      definition.per_contact !== (input.contact_id !== undefined) ||
      (input.contact_id !== undefined && !/^ct_[a-f0-9]{24}$/.test(input.contact_id))
    )
      throw new KnowledgeRefusal('Supply a contact id exactly for per-contact levels.');
    checkPublicKind(input.kind, definition.kind === 'sayable');
    return { level, public: level === 'public', contact_id: input.contact_id };
  }

  /** Writes one entry node and keeps its public mirror in step. */
  const writeEntry = async (
    entry: {
      id: string;
      kind: EntryKind;
      title: string;
      body: string;
      tags: readonly string[];
      level: string;
      contact_id: string | undefined;
      public: boolean;
    },
    importFile: string | null,
    wasPublic: boolean,
    deferProjection = false,
  ): Promise<KnowledgeEntry> => {
    checkPublicKind(entry.kind, entry.public);
    const props: Record<string, string> = { level: entry.level };
    if (entry.tags.length > 0) props.tags = [...new Set(entry.tags)].join(',');
    if (importFile !== null) props.import_file = importFile;
    const node = await builtinGraph().upsertNode({
      id: nodeId(entry.id),
      kind: entry.kind,
      title: entry.title,
      body: entry.body,
      props,
      ...(entry.contact_id ? { contactId: entry.contact_id } : {}),
      visibility: entry.public ? 'public' : 'private',
    });
    const key = nodeId(entry.id);
    if (entry.public) {
      await deps.builtin.put(
        key,
        { id: key, kind: entry.kind, title: entry.title, body: entry.body, updated_at: node.updated_at.slice(0, 10) },
        { visibility: 'public', provenance: 'operator' },
      );
    } else if (wasPublic) {
      await deps.builtin.put(key, { id: key }, { visibility: 'private', provenance: 'operator' });
      await deps.dropPublicRecord(key);
    }
    if (!deferProjection && (entry.public || wasPublic)) await deps.syncPublic?.();
    return toEntry(node);
  };

  const allEntries = async (): Promise<KnowledgeEntry[]> => {
    const graph = builtinGraph();
    const out: KnowledgeEntry[] = [];
    for (const kind of ENTRY_KINDS) {
      for (const node of await graph.listNodes({ kind })) {
        if (node.id.startsWith(NODE_PREFIX)) out.push(toEntry(node));
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  };

  const same = (a: KnowledgeEntry, b: ImportEntry): boolean =>
    a.kind === b.kind &&
    a.title === b.title &&
    a.body === b.body &&
    a.level === placement(b).level &&
    a.contact_id === b.contact_id &&
    a.tags.join(',') === [...new Set(b.tags ?? [])].join(',');

  const plan = async (file: string, entries: readonly ImportEntry[], prune: boolean): Promise<ImportPlan> => {
    const existing = new Map((await allEntries()).map((e) => [e.id, e]));
    const added: string[] = [];
    const updated: string[] = [];
    const unchanged: string[] = [];
    const madePublic: string[] = [];
    for (const entry of entries) {
      const current = existing.get(entry.id);
      if (current === undefined) added.push(entry.id);
      else if (same(current, entry) && current.import_file === file) unchanged.push(entry.id);
      else updated.push(entry.id);
      if (placement(entry).public && current?.public !== true) madePublic.push(entry.id);
    }
    const inFile = new Set(entries.map((e) => e.id));
    const removed = prune
      ? [...existing.values()].filter((e) => e.import_file === file && !inFile.has(e.id)).map((e) => e.id)
      : [];
    return { added, updated, unchanged, removed, made_public: madePublic };
  };

  // --- the draft list ---

  const readDraft = async (): Promise<WaitingDraft | undefined> => {
    const text = await deps.draft?.read();
    if (text === undefined) return undefined;
    const parsed = knowledgeDraftSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new KnowledgeRefusal('The draft cannot be read by this version; draft it again.');
    const existing = await allEntries();
    return {
      ...parsed.data,
      entries: parsed.data.entries.map((entry) => ({
        ...entry,
        similar: existing.find((one) => one.title === entry.title)?.id ?? null,
        known: existing.some((one) => one.public && one.title === entry.title && one.body === entry.body),
      })),
    };
  };

  const freeId = (title: string, taken: ReadonlySet<string>): string => {
    const base = entryIdFromTitle(title);
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    return id;
  };

  // --- contacts ---

  const contactsGraph = (writer: MemoryWriter = 'operator'): KnowledgeGraph => {
    const { adapterId, memory, reason } = deps.contacts;
    if (memory === undefined) {
      throw new KnowledgeRefusal(reason ?? `Contacts are not supported by ${adapterId}.`);
    }
    if (!memory.features().graph || memory.graph === undefined) {
      throw new KnowledgeRefusal(
        `Contacts are not supported by ${adapterId}: it keeps no knowledge graph. Nothing was changed.`,
      );
    }
    return memory.graph(writer);
  };

  const personContactId = (keys: ContactKeysInput): string | undefined => {
    if (keys.phone !== undefined) return contactIdFor({ contactSalt: deps.contactSalt }, 'phone', keys.phone);
    if (keys.email !== undefined) return contactIdFor({ contactSalt: deps.contactSalt }, 'email', keys.email);
    return undefined;
  };

  const orgId = (name: string, domain: string | undefined): string =>
    `org-${createHash('sha256')
      .update(`${deps.contactSalt}:${(domain ?? name).trim().toLowerCase()}`, 'utf8')
      .digest('hex')
      .slice(0, 24)}`;

  const toContact = async (graph: KnowledgeGraph, node: KnowledgeNode): Promise<Contact> => {
    const relations: ContactRelation[] = [];
    const at = now();
    const operatorValue = str(node.props.operator_relation);
    if (operatorValue !== null) {
      const from = str(node.props.operator_relation_from);
      const to = str(node.props.operator_relation_to);
      relations.push({
        rel: 'relates_to_operator',
        value: operatorValue,
        valid_from: from,
        valid_to: to,
        status: windowStatus(from, to, at),
      });
    }
    const orgIdValue = str(node.props.works_at);
    if (orgIdValue !== null) {
      const org = await graph.getNode(orgIdValue);
      const from = str(node.props.works_at_from);
      const to = str(node.props.works_at_to);
      if (org !== undefined) {
        relations.push({
          rel: 'works_at',
          value: org.title,
          valid_from: from,
          valid_to: to,
          status: windowStatus(from, to, at),
        });
      }
    }
    return {
      kind: node.kind === 'organization' ? 'organization' : 'person',
      name: node.title,
      email: str(node.props.email),
      phone: str(node.props.phone),
      domain: str(node.props.domain),
      relations,
    };
  };

  const isContactNode = (node: KnowledgeNode): boolean =>
    (node.kind === 'person' || node.kind === 'organization') && node.id !== OPERATOR_NODE_ID;

  const lookupNodes = async (graph: KnowledgeGraph, ref: ContactRef): Promise<KnowledgeNode[]> => {
    const found = new Map<string, KnowledgeNode>();
    const probes: Array<[ContactLookupKind | 'domain' | 'name', string | undefined]> = [
      ['phone', ref.phone],
      ['email', ref.email],
      ['domain', ref.domain],
      ['name', ref.name],
    ];
    for (const [kind, value] of probes) {
      if (value === undefined) continue;
      for (const node of await graph.lookup(kind, value)) if (isContactNode(node)) found.set(node.id, node);
    }
    return [...found.values()];
  };

  const resolveOne = async (graph: KnowledgeGraph, ref: ContactRef, what: string): Promise<KnowledgeNode> => {
    const nodes = await lookupNodes(graph, ref);
    if (nodes.length === 0) throw new KnowledgeRefusal(`No ${what} matches that key. Nothing was changed.`);
    if (nodes.length > 1) {
      throw new KnowledgeRefusal(
        `More than one ${what} matches that key; name it by phone or email. Nothing was changed.`,
      );
    }
    return nodes[0] as KnowledgeNode;
  };

  const keysOf = (node: { title: string; props: Readonly<Record<string, unknown>> }): KnowledgeKey[] => {
    const keys: KnowledgeKey[] = [{ kind: 'name', value: node.title }];
    for (const kind of ['email', 'phone', 'domain'] as const) {
      const value = str(node.props[kind]);
      if (value !== null) keys.push({ kind, value });
    }
    return keys;
  };

  const ensureOperatorNode = async (graph: KnowledgeGraph): Promise<void> => {
    if ((await graph.getNode(OPERATOR_NODE_ID)) === undefined) {
      await graph.upsertNode({ id: OPERATOR_NODE_ID, kind: 'organization', title: 'Operator', visibility: 'private' });
    }
  };

  return {
    async addEntry(input) {
      const id = input.id ?? entryIdFromTitle(input.title);
      if ((await readEntry(id)) !== undefined) {
        const hint = input.id === undefined ? ' (taken from the title; give another with --id)' : '';
        throw new KnowledgeRefusal(
          `An entry with id ${id} already exists${hint}; use knowledge update. Nothing was changed.`,
        );
      }
      return writeEntry(
        {
          id,
          kind: input.kind,
          title: input.title,
          body: input.body,
          tags: input.tags ?? [],
          ...placement(input),
        },
        null,
        false,
      );
    },

    async updateEntry(id, patch) {
      const current = await readEntry(id);
      if (current === undefined) throw new KnowledgeRefusal(`There is no entry ${id}. Nothing was changed.`);
      return writeEntry(
        {
          id,
          kind: patch.kind ?? current.kind,
          title: patch.title ?? current.title,
          body: patch.body ?? current.body,
          tags: patch.tags ?? current.tags,
          ...placement({
            kind: patch.kind ?? current.kind,
            ...(patch.public === undefined
              ? { level: current.level, contact_id: current.contact_id }
              : { public: patch.public }),
          }),
        },
        current.import_file,
        current.public,
      );
    },

    getEntry: readEntry,

    async listEntries(filter = {}) {
      return (await allEntries()).filter(
        (e) =>
          (filter.kind === undefined || e.kind === filter.kind) &&
          (filter.tag === undefined || e.tags.includes(filter.tag)) &&
          (filter.public === undefined || e.public === filter.public),
      );
    },

    async searchEntries(query, limit = 20) {
      const hits = await builtinGraph().search(query, {
        kinds: [...ENTRY_KINDS],
        limit: Math.min(20, Math.max(1, limit)),
      });
      return hits.filter((hit) => hit.node.id.startsWith(NODE_PREFIX)).map((hit) => toEntry(hit.node));
    },

    async removeEntry(id) {
      const current = await readEntry(id);
      if (current === undefined) return false;
      if (current.public) {
        await deps.builtin.put(nodeId(id), { id: nodeId(id) }, { visibility: 'private', provenance: 'operator' });
        await deps.dropPublicRecord(nodeId(id));
      }
      const removed = await builtinGraph().removeNode(nodeId(id));
      if (current.public) await deps.syncPublic?.();
      return removed;
    },

    planImport: plan,

    async applyImport(file, entries, prune) {
      const result = await plan(file, entries, prune);
      const existing = new Map((await allEntries()).map((e) => [e.id, e]));
      const change = new Set([...result.added, ...result.updated]);
      for (const entry of entries) {
        if (!change.has(entry.id)) continue;
        await writeEntry(
          {
            id: entry.id,
            kind: entry.kind,
            title: entry.title,
            body: entry.body,
            tags: entry.tags ?? [],
            ...placement(entry),
          },
          file,
          existing.get(entry.id)?.public === true,
          true,
        );
      }
      for (const id of result.removed) {
        const current = existing.get(id);
        if (current?.public === true) {
          await deps.builtin.put(nodeId(id), { id: nodeId(id) }, { visibility: 'private', provenance: 'operator' });
          await deps.dropPublicRecord(nodeId(id));
        }
        await builtinGraph().removeNode(nodeId(id));
      }
      if (change.size || result.removed.length) await deps.syncPublic?.();
      return result;
    },

    readDraft,

    async saveDraft(draft) {
      if (deps.draft === undefined) throw new KnowledgeRefusal('This build keeps no drafts. Nothing was changed.');
      await deps.draft.write(JSON.stringify(knowledgeDraftSchema.parse(draft)));
      return (await readDraft()) as WaitingDraft;
    },

    async approveDraft(id, except) {
      const draft = await readDraft();
      if (draft === undefined || draft.id !== id) {
        throw new KnowledgeRefusal(
          'That list is not waiting any more: it was approved, or a newer draft took its place. Read the list again with knowledge drafts. Nothing was changed.',
        );
      }
      const unknown = except.filter((number) => !draft.entries.some((entry) => entry.number === number));
      if (unknown.length > 0) {
        throw new KnowledgeRefusal(`The list has no entry ${unknown.join(', ')}. Nothing was changed.`);
      }
      const wanted = draft.entries.filter((entry) => !except.includes(entry.number));
      if (wanted.length === 0) throw new KnowledgeRefusal('Every entry was left out. Nothing was changed.');
      const taken = new Set((await allEntries()).map((entry) => entry.id));
      const added: KnowledgeEntry[] = [];
      try {
        for (const { kind, title, body, known } of wanted) {
          if (known) continue;
          const entryId = freeId(title, taken);
          taken.add(entryId);
          const entry = { id: entryId, kind, title, body, tags: [], ...placement({ kind, public: true }) };
          added.push(await writeEntry(entry, null, false, true));
        }
      } finally {
        // What was written is heard or not heard as one: a failure half way leaves the copy in step.
        if (added.length > 0) await deps.syncPublic?.();
      }
      await deps.draft?.clear();
      return { added, skipped: wanted.filter((entry) => entry.known).map((entry) => entry.number) };
    },

    async publishFacts(facts) {
      const entries = await allEntries();
      const taken = new Set(entries.map((entry) => entry.id));
      const ids: string[] = [];
      let written = false;
      try {
        for (const { entryId, kind, title, body } of facts) {
          const own = entries.find((entry) => entry.id === entryId);
          const same = entries.find((entry) => entry.public && entry.title === title && entry.body === body);
          if (own === undefined && same !== undefined) {
            ids.push(same.id);
            continue;
          }
          const id = own?.id ?? freeId(title, taken);
          taken.add(id);
          ids.push(id);
          if (own !== undefined && own === same) continue;
          const entry = { id, kind, title, body, tags: own?.tags ?? [], ...placement({ kind, public: true }) };
          await writeEntry(entry, own?.import_file ?? null, own?.public === true, true);
          written = true;
        }
      } finally {
        if (written) await deps.syncPublic?.();
      }
      return ids;
    },

    contactsAdapter: deps.contacts.adapterId,

    async addContact(kind, name, keys) {
      const graph = contactsGraph();
      if (kind === 'person' && keys.phone === undefined && keys.email === undefined) {
        throw new KnowledgeRefusal(
          'A person needs a phone number or an email, so it can be named later. Nothing was changed.',
        );
      }
      if (kind === 'organization' && keys.phone !== undefined) {
        throw new KnowledgeRefusal('An organization is named by its domain or name, not a phone. Nothing was changed.');
      }
      const existing = await lookupNodes(
        graph,
        kind === 'person' ? { phone: keys.phone, email: keys.email } : { domain: keys.domain },
      );
      const prior = existing.find((node) => node.kind === kind);
      const contactId = kind === 'person' ? personContactId(keys) : undefined;
      const id =
        prior?.id ?? (kind === 'person' ? `person-${(contactId as string).slice(3)}` : orgId(name, keys.domain));
      const props: Record<string, string | number | boolean | null> = { ...(prior?.props ?? {}) };
      if (keys.email !== undefined) props.email = keys.email;
      if (keys.phone !== undefined) props.phone = keys.phone;
      if (keys.domain !== undefined) props.domain = keys.domain;
      const node = await graph.upsertNode({
        id,
        kind,
        title: name,
        props,
        visibility: 'private',
        ...(prior?.contactId !== undefined
          ? { contactId: prior.contactId }
          : contactId !== undefined
            ? { contactId }
            : {}),
      });
      await graph.setKeys(id, keysOf(node));
      return { contact: await toContact(graph, node), created: prior === undefined };
    },

    async showContact(ref) {
      const graph = contactsGraph();
      const nodes = await lookupNodes(graph, ref);
      if (nodes.length === 0) return undefined;
      return toContact(graph, nodes[0] as KnowledgeNode);
    },

    async findContacts(ref) {
      const graph = contactsGraph();
      return Promise.all((await lookupNodes(graph, ref)).map((node) => toContact(graph, node)));
    },

    async linkContact(person, link) {
      const graph = contactsGraph();
      const node = await resolveOne(graph, person, 'contact');
      if (node.kind !== 'person') throw new KnowledgeRefusal('Only a person can be linked. Nothing was changed.');
      if (link.valid_from !== undefined && link.valid_to !== undefined && link.valid_from > link.valid_to) {
        throw new KnowledgeRefusal('valid_from is after valid_to. Nothing was changed.');
      }
      const window = {
        ...(link.valid_from !== undefined ? { valid_from: link.valid_from } : {}),
        ...(link.valid_to !== undefined ? { valid_to: link.valid_to } : {}),
      };
      const props: Record<string, string | number | boolean | null> = { ...node.props };
      if (link.rel === 'relates_to_operator') {
        const value = link.value ?? 'unknown';
        if (!(OPERATOR_RELATION_VALUES as readonly string[]).includes(value)) {
          throw new KnowledgeRefusal(`${value} is not a relation value. Nothing was changed.`);
        }
        await ensureOperatorNode(graph);
        await graph.unlink(node.id, OPERATOR_NODE_ID, 'relates_to_operator');
        await graph.link({
          from: node.id,
          to: OPERATOR_NODE_ID,
          rel: 'relates_to_operator',
          ...window,
          visibility: 'private',
          provenance: 'operator',
        });
        props.operator_relation = value;
        props.operator_relation_from = link.valid_from ?? null;
        props.operator_relation_to = link.valid_to ?? null;
      } else {
        if (link.organization === undefined) {
          throw new KnowledgeRefusal('works_at needs the organization, by domain or name. Nothing was changed.');
        }
        const org = await resolveOne(graph, link.organization, 'organization');
        if (org.kind !== 'organization')
          throw new KnowledgeRefusal('works_at must point at an organization. Nothing was changed.');
        const previous = str(node.props.works_at);
        if (previous !== null) await graph.unlink(node.id, previous, 'works_at');
        await graph.link({
          from: node.id,
          to: org.id,
          rel: 'works_at',
          ...window,
          visibility: 'private',
          provenance: 'operator',
        });
        props.works_at = org.id;
        props.works_at_from = link.valid_from ?? null;
        props.works_at_to = link.valid_to ?? null;
      }
      const updated = await graph.upsertNode({
        id: node.id,
        kind: node.kind,
        title: node.title,
        props,
        visibility: 'private',
        ...(node.contactId !== undefined ? { contactId: node.contactId } : {}),
      });
      return toContact(graph, updated);
    },

    async importContacts(opts) {
      // Check that the selected adapter supports a graph before parsing or writing.
      contactsGraph('import');
      return runContactImport(
        {
          contactSalt: deps.contactSalt,
          readGraph: () => contactsGraph('import'),
          withImportTransaction: (fn) =>
            deps.withImportTransaction !== undefined ? deps.withImportTransaction(fn) : fn(contactsGraph('import')),
        },
        {
          ...opts,
          now: opts.now ?? (() => now().toISOString()),
        },
      );
    },
  };
}
