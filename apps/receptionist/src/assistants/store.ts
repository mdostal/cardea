// The install's assistants and each role's pairing, in the registry database (`instance.db`) (PANT-3333, D108).
//
// A receptionist with no stored pairing keeps working as it did: its own name (the registry brand) and its own
// installed character are a derived assistant with its slug, locked to it, serving people outside. Nothing is
// written for it until the operator stores an assistant with that slug or pairs the role.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CharacterVoiceSchema } from '../character/format.js';
import { isCharacterId, libraryDirOf, readLibraryCharacter, receptionistCharacterId } from '../character/library.js';
import { characterLibraryMigrated, migrateCharacterLibrary } from '../character/library-migration.js';
import { characterDirOf, readInstalledCharacter } from '../character/store.js';
import type { HomePath } from '../home/resolve.js';
import { SETUP_HELPER_SLUG } from '../setup-chat/helper.js';
import { personOf } from '../store/answers-for.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import { DEFAULT_FACE, FACES, type Face, faceOptions } from './face.js';
import { type Greetings, storedGreetings } from './greetings.js';
import {
  type Assistant,
  type AssistantFrom,
  allowedAssistants,
  mixProblem,
  type Personality,
  personalitySchema,
  pickAssistant,
  type RoleAudience,
  type RoleMix,
  type RolePairing,
} from './model.js';
import { type JobId, jobOf, type NameRow, type ShownName, shownNames } from './names.js';

/** Why a change to the assistants or pairings was refused. */
export class AssistantsError extends Error {
  constructor(
    readonly code:
      | 'unknown_role'
      | 'unknown_assistant'
      | 'unknown_character'
      | 'in_use'
      | 'derived'
      | 'bad_mix'
      | 'not_allowed'
      | 'face_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'AssistantsError';
  }
}

export async function withRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    await migrateCharacterLibrary(home, store);
    await seedFaces(home, store);
    return await fn(store);
  } finally {
    await store.close();
  }
}

interface AssistantRow {
  slug: string;
  name: string;
  personality_json: string | null;
  character: string | null;
  character_of: string | null;
  voice_json: string | null;
  meeting_name: string | null;
}

interface PairingRow {
  slug: string;
  brand: string;
  audience: RoleAudience | null;
  default_assistant: string | null;
  allowed_json: string | null;
  pick: 'default' | 'mix' | null;
  mix_json: string | null;
}

function personalityOf(json: string | null): Personality {
  if (json === null) return {};
  const parsed = personalitySchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : {};
}

function voiceOf(json: string | null): Assistant['voice'] {
  if (json === null) return undefined;
  const parsed = CharacterVoiceSchema.safeParse(JSON.parse(json));
  return parsed.success && Object.keys(parsed.data).length > 0 ? parsed.data : undefined;
}

/** Why the assistants could not be read: one still names `characterOf` after the library migration. */
export class AssistantLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantLoadError';
  }
}

/**
 * Before the library migration has run (it failed, or this registry predates it), an assistant's old
 * `characterOf` still wears that receptionist's character. After it, `characterOf` is refused.
 */
function storedAssistant(home: HomePath, row: AssistantRow, migrated: boolean): Assistant {
  let character = row.character;
  if (row.character_of !== null) {
    if (migrated) {
      throw new AssistantLoadError(
        `Assistant ${row.slug} still has characterOf (character_of = ${JSON.stringify(row.character_of)}), ` +
          'which the character library replaced; set its character with cardea assistants set --character <id>.',
      );
    }
    character ??= receptionistCharacterId(home, row.character_of);
  }
  const voice = voiceOf(row.voice_json);
  return {
    slug: row.slug,
    name: row.name,
    personality: personalityOf(row.personality_json),
    character,
    ...(voice === undefined ? {} : { voice }),
    ...(row.meeting_name === null ? {} : { meetingName: row.meeting_name }),
    derived: false,
  };
}

function mixOf(row: PairingRow): RoleMix | undefined {
  if (row.pick !== 'mix' || row.mix_json === null) return undefined;
  const parsed = JSON.parse(row.mix_json) as { weights?: unknown; keep_per_contact?: unknown; turn?: unknown };
  const weights: Record<string, number> = {};
  if (typeof parsed.weights === 'object' && parsed.weights !== null) {
    for (const [assistant, weight] of Object.entries(parsed.weights)) {
      if (typeof weight === 'number') weights[assistant] = weight;
    }
  }
  return {
    weights,
    keepPerContact: parsed.keep_per_contact !== false,
    ...(parsed.turn === 'week' ? { turn: 'week' as const } : {}),
  };
}

function pairingOf(row: PairingRow): RolePairing {
  if (row.audience === null || row.default_assistant === null) {
    return { role: row.slug, audience: 'outside', defaultAssistant: row.slug, allowed: [], derived: true };
  }
  const allowed = JSON.parse(row.allowed_json ?? '[]') as unknown;
  const mix = mixOf(row);
  return {
    role: row.slug,
    audience: row.audience,
    defaultAssistant: row.default_assistant,
    allowed: Array.isArray(allowed) ? allowed.filter((a): a is string => typeof a === 'string') : [],
    derived: false,
    ...(mix === undefined ? {} : { mix }),
  };
}

/** What the install holds now: every assistant (stored and derived) and every role's pairing. */
export interface AssistantsState {
  assistants: Assistant[];
  pairings: RolePairing[];
}

async function state(home: HomePath, store: Store): Promise<AssistantsState> {
  const migrated = await characterLibraryMigrated(store);
  const stored = (
    await store.all<AssistantRow>(
      `select slug, name, personality_json, character, character_of, voice_json, meeting_name
         from assistants order by slug`,
    )
  ).map((row) => storedAssistant(home, row, migrated));
  const rows = await store.all<PairingRow>(
    `select r.slug, r.brand, p.audience, p.default_assistant, p.allowed_json, p.pick, p.mix_json
       from receptionists r left join role_assistants p on p.receptionist_id = r.id
      where r.state != 'removing' order by r.slug`,
  );
  const pairings = rows.map(pairingOf);
  const known = new Set(stored.map((a) => a.slug));
  // Each receptionist whose pairing still names its own slug, with no assistant stored under it, keeps its own.
  const derived: Assistant[] = rows
    .filter((row) => !known.has(row.slug) && pairings.some((p) => allowedAssistants(p).includes(row.slug)))
    .map((row) => ({
      slug: row.slug,
      name: personOf(row.brand) || row.brand,
      personality: {},
      character: receptionistCharacterId(home, row.slug),
      derived: true,
    }));
  const assistants = [...stored, ...derived].sort((a, b) => a.slug.localeCompare(b.slug));
  return { assistants, pairings };
}

/** The same against an open registry store, for a caller already inside its own transaction. */
export function assistantsIn(home: HomePath, store: Store): Promise<AssistantsState> {
  return state(home, store);
}

/** Every assistant and every role's pairing, the derived ones included. */
export function readAssistants(home: HomePath): Promise<AssistantsState> {
  return withRegistry(home, (store) => state(home, store));
}

/** The same, or nothing stored when the install has no registry yet: a first setup creates none to read it. */
export function readAssistantsIfAny(home: HomePath): Promise<AssistantsState> {
  return existsSync(join(home, INSTANCE_DB)) ? readAssistants(home) : Promise.resolve({ assistants: [], pairings: [] });
}

/** The name shown to the operator for each of `slugs` (PANT-3519); empty when the install has no registry yet. */
export function readShownNames(home: HomePath, slugs: readonly string[]): Promise<Map<string, ShownName>> {
  if (!existsSync(join(home, INSTANCE_DB))) return Promise.resolve(new Map());
  return withRegistry(home, async (store) => {
    const rows = await store.all<{ slug: string; operator_name: string | null; job: string | null }>(
      'select slug, operator_name, job from receptionists order by created_at, slug',
    );
    const named = rows
      .filter((row) => slugs.includes(row.slug))
      .map((row): NameRow => ({ slug: row.slug, operatorName: row.operator_name, job: row.job }));
    return shownNames(named, await state(home, store));
  });
}

/**
 * Whether an assistant wears a character, which always has a still picture: its folder is checked when it is taken in,
 * so this only looks that it is there. Reading and checking every image would slow a list that is read on each page.
 */
function wearsCharacter(home: HomePath, assistant: Assistant): boolean {
  const { character } = assistant;
  if (character === null) {
    return assistant.derived && existsSync(join(characterDirOf(home, assistant.slug), 'character.yaml'));
  }
  return isCharacterId(character) && existsSync(join(libraryDirOf(home, character), 'character.yaml'));
}

/** What a list that draws receptionists as faces and groups needs of one of them (PANT-3747). */
export interface ReceptionistCard extends ShownName {
  /** The role template it works as; null for the setup helper, which has no job. */
  job: JobId | null;
  audience: RoleAudience;
  /** Who answers by default; `picture` when the character it wears has a still picture. */
  assistant: { slug: string; name: string; picture: boolean } | null;
  /** The ids of the phone lines it answers. */
  lines: string[];
}

/** The cards of `slugs`, compared with nothing outside it; empty when the install has no registry yet. */
export function readReceptionistCards(
  home: HomePath,
  slugs: readonly string[],
): Promise<Map<string, ReceptionistCard>> {
  if (!existsSync(join(home, INSTANCE_DB))) return Promise.resolve(new Map());
  return withRegistry(home, async (store) => {
    const rows = await store.all<{ slug: string; operator_name: string | null; job: string | null }>(
      `select slug, operator_name, job from receptionists
        where slug in (select value from json_each(?)) order by created_at, slug`,
      [JSON.stringify(slugs)],
    );
    const lines = await store.all<{ slug: string; line_id: string }>(
      'select r.slug, l.line_id from phone_lines l join receptionists r on r.id = l.target_id order by l.number',
    );
    const now = await state(home, store);
    const names = shownNames(
      rows.map((row): NameRow => ({ slug: row.slug, operatorName: row.operator_name, job: row.job })),
      now,
    );
    return new Map(
      rows.map((row) => {
        const pairing = now.pairings.find((p) => p.role === row.slug);
        const audience = pairing?.audience ?? 'outside';
        const who = now.assistants.find((a) => a.slug === pairing?.defaultAssistant);
        const card: ReceptionistCard = {
          ...(names.get(row.slug) ?? { name: row.slug, named: false }),
          job: row.slug === SETUP_HELPER_SLUG ? null : jobOf(row, audience),
          audience,
          assistant: who === undefined ? null : { slug: who.slug, name: who.name, picture: wearsCharacter(home, who) },
          lines: lines.filter((line) => line.slug === row.slug).map((line) => line.line_id),
        };
        return [row.slug, card] as const;
      }),
    );
  });
}

/** Stores the operator's own name for a receptionist, or null for the usual one. False when there is no such one. */
export function writeOperatorName(home: HomePath, slug: string, name: string | null): Promise<boolean> {
  return withRegistry(
    home,
    async (store) =>
      (await store.run('update receptionists set operator_name = ? where slug = ?', [name, slug])).changes > 0,
  );
}

/** Stores the role template a receptionist was set up with, for its usual name. */
export function writeJob(home: HomePath, slug: string, job: string): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run('update receptionists set job = ? where slug = ?', [job, slug]);
  });
}

/** Forgets one role's stored pairing: it keeps its own assistant again. Used by setup's rollback (PANT-3336). */
export function removePairing(home: HomePath, role: string): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run(
      'delete from role_assistants where receptionist_id in (select id from receptionists where slug = ?)',
      [role],
    );
  });
}

/** The pairing of one role and the assistants it may use, or undefined for a slug that is no role here. */
export async function readRole(
  home: HomePath,
  role: string,
): Promise<{ pairing: RolePairing; assistants: Assistant[] } | undefined> {
  const current = await readAssistants(home);
  const pairing = current.pairings.find((p) => p.role === role);
  if (pairing === undefined) return undefined;
  const names = new Set(allowedAssistants(pairing));
  return { pairing, assistants: current.assistants.filter((a) => names.has(a.slug)) };
}

/** Stores or replaces one assistant. `character` must be a character in this install's library. */
export function writeAssistant(home: HomePath, assistant: Omit<Assistant, 'derived'>, now = Date.now()): Promise<void> {
  return withRegistry(home, async (store) => {
    if (assistant.character !== null && readLibraryCharacter(home, assistant.character) === null) {
      throw new AssistantsError(
        'unknown_character',
        `There is no character ${assistant.character} in this install's library; cardea character list shows them.`,
      );
    }
    await store.run(
      `insert into assistants
         (slug, name, personality_json, character, character_of, voice_json, meeting_name, created_at, updated_at)
       values (?, ?, ?, ?, null, ?, ?, ?, ?)
       on conflict (slug) do update set name = excluded.name, personality_json = excluded.personality_json,
         character = excluded.character, character_of = null, voice_json = excluded.voice_json,
         meeting_name = excluded.meeting_name, updated_at = excluded.updated_at`,
      [
        assistant.slug,
        assistant.name,
        JSON.stringify(personalitySchema.parse(assistant.personality)),
        assistant.character,
        assistant.voice === undefined ? null : JSON.stringify(CharacterVoiceSchema.parse(assistant.voice)),
        assistant.meetingName ?? null,
        now,
        now,
      ],
    );
  });
}

/** Removes one stored assistant; refused while any role uses it by default or allows it. */
export function removeAssistant(home: HomePath, slug: string): Promise<void> {
  return withRegistry(home, async (store) => {
    const current = await state(home, store);
    const found = current.assistants.find((a) => a.slug === slug);
    if (found === undefined) throw new AssistantsError('unknown_assistant', `There is no assistant ${slug}.`);
    if (found.derived) {
      throw new AssistantsError(
        'derived',
        `${slug} is the receptionist's own name and character; it has nothing stored.`,
      );
    }
    const users = current.pairings.filter((p) => allowedAssistants(p).includes(slug)).map((p) => p.role);
    if (users.length > 0) {
      throw new AssistantsError(
        'in_use',
        `Assistant ${slug} is used by ${users.join(', ')}; pair those roles with another assistant first.`,
      );
    }
    await store.run('delete from assistants where slug = ?', [slug]);
    await store.run('delete from assistant_faces where slug = ?', [slug]);
    await store.run('delete from assistant_greetings where slug = ?', [slug]);
  });
}

/** The registry `meta` key migration 0022 sets on an install that had receptionists before faces were a choice. */
export const FACES_SEED_MARKER = 'assistant_faces_seed';

/**
 * Once, on an install that predates the face choice (PANT-3429): every assistant whose character has a 3D model
 * was drawn in 3D, so it keeps 3d, and one with layered 2D art and no model keeps 2d. Runs after the library
 * migration, which settles what each one wears.
 */
async function seedFaces(home: HomePath, store: Store, now = Date.now()): Promise<void> {
  const pending = async (s: Store) =>
    (await s.get<{ value: string }>('select value from meta where key = ?', [FACES_SEED_MARKER])) !== undefined;
  if (!(await pending(store))) return;
  let current: AssistantsState;
  try {
    current = await state(home, store);
  } catch (err) {
    // An assistant that cannot be read is refused to every reader too; seed once it is fixed.
    if (err instanceof AssistantLoadError) return;
    throw err;
  }
  await store.transaction(async (tx) => {
    if (!(await pending(tx))) return;
    const wearing = new Map<string, string | null>(current.assistants.map((a) => [a.slug, a.character]));
    for (const pairing of current.pairings) {
      if (!wearing.has(pairing.role)) wearing.set(pairing.role, receptionistCharacterId(home, pairing.role));
    }
    for (const [slug, id] of wearing) {
      const character = id === null ? readInstalledCharacter(home, slug) : readLibraryCharacter(home, id);
      const has = (face: Face) => faceOptions(character).some((o) => o.face === face && o.available);
      const face = has('3d') ? '3d' : has('2d') ? '2d' : null;
      if (face === null) continue;
      await tx.run(
        'insert into assistant_faces (slug, face, updated_at) values (?, ?, ?) on conflict (slug) do nothing',
        [slug, face, now],
      );
    }
    await tx.run('delete from meta where key = ?', [FACES_SEED_MARKER]);
  });
}

/**
 * Each assistant's stored face choice, by slug; an assistant missing here is drawn as `DEFAULT_FACE`. An install
 * with no registry yet has none, and reading creates none.
 */
export function readFaces(home: HomePath): Promise<Record<string, Face>> {
  if (!existsSync(join(home, INSTANCE_DB))) return Promise.resolve({});
  return withRegistry(home, async (store) => facesIn(store));
}

async function facesIn(store: Store): Promise<Record<string, Face>> {
  const rows = await store.all<{ slug: string; face: string }>('select slug, face from assistant_faces');
  const faces: Record<string, Face> = {};
  for (const row of rows) if ((FACES as readonly string[]).includes(row.face)) faces[row.slug] = row.face as Face;
  return faces;
}

/** The face choice of one assistant, or `DEFAULT_FACE` when none is stored. */
export async function readFace(home: HomePath, slug: string): Promise<Face> {
  return (await readFaces(home))[slug] ?? DEFAULT_FACE;
}

/**
 * Stores how assistant `slug` (stored or derived) is drawn. Refused for an assistant that is not here, and for a
 * face its character has no files for, with the reason.
 */
export function writeFace(home: HomePath, slug: string, face: Face, now = Date.now()): Promise<Assistant> {
  return withRegistry(home, async (store) => {
    const current = await state(home, store);
    const found = current.assistants.find((a) => a.slug === slug);
    if (found === undefined) throw new AssistantsError('unknown_assistant', `There is no assistant ${slug}.`);
    const option = faceOptions(wornCharacter(home, found)).find((o) => o.face === face);
    if (option !== undefined && !option.available) {
      throw new AssistantsError('face_unavailable', `${slug} cannot use the ${face} face: ${option.reason}.`);
    }
    await store.run(
      `insert into assistant_faces (slug, face, updated_at) values (?, ?, ?)
       on conflict (slug) do update set face = excluded.face, updated_at = excluded.updated_at`,
      [slug, face, now],
    );
    return found;
  });
}

/** The stored greetings of one assistant (PANT-3657) with its name; `greetings` is undefined when none are stored. */
export function readGreetings(
  home: HomePath,
  slug: string,
): Promise<{ assistant: Assistant | undefined; greetings: Greetings | undefined }> {
  if (!existsSync(join(home, INSTANCE_DB))) return Promise.resolve({ assistant: undefined, greetings: undefined });
  return withRegistry(home, async (store) => ({
    assistant: (await state(home, store)).assistants.find((a) => a.slug === slug),
    greetings: await greetingsIn(store, slug),
  }));
}

/** The greetings one assistant picks from as it answers, without reading who it is. */
export function readGreetingList(home: HomePath, slug: string): Promise<Greetings | undefined> {
  if (!existsSync(join(home, INSTANCE_DB))) return Promise.resolve(undefined);
  return withRegistry(home, (store) => greetingsIn(store, slug));
}

async function greetingsIn(store: Store, slug: string): Promise<Greetings | undefined> {
  const row = await store.get<{ greetings_json: string }>(
    'select greetings_json from assistant_greetings where slug = ?',
    [slug],
  );
  return row === undefined ? undefined : storedGreetings(row.greetings_json);
}

/** Stores the whole list of assistant `slug` (stored or derived); an empty one with every kind on takes it away. */
export function writeGreetings(home: HomePath, slug: string, greetings: Greetings, now = Date.now()): Promise<void> {
  return withRegistry(home, async (store) => {
    if (!(await state(home, store)).assistants.some((a) => a.slug === slug))
      throw new AssistantsError('unknown_assistant', `There is no assistant ${slug}.`);
    if (greetings.lines.length === 0 && greetings.off.length === 0) {
      await store.run('delete from assistant_greetings where slug = ?', [slug]);
      return;
    }
    await store.run(
      `insert into assistant_greetings (slug, greetings_json, updated_at) values (?, ?, ?)
       on conflict (slug) do update set greetings_json = excluded.greetings_json, updated_at = excluded.updated_at`,
      [slug, JSON.stringify(greetings), now],
    );
  });
}

/** The character an assistant wears: its library character, or a derived one's old-layout character. */
export function wornCharacter(home: HomePath, assistant: Assistant) {
  if (assistant.character !== null) return readLibraryCharacter(home, assistant.character);
  return assistant.derived ? readInstalledCharacter(home, assistant.slug) : null;
}

/**
 * Checks a pairing against what is stored: the role must be a receptionist here and every assistant it names
 * either stored or the role's own derived one. Throws AssistantsError; writes nothing. Returns every pairing,
 * for the wall check.
 */
export function checkPairing(home: HomePath, next: Omit<RolePairing, 'derived'>): Promise<RolePairing[]> {
  return withRegistry(home, async (store) => {
    const current = await state(home, store);
    if (!current.pairings.some((p) => p.role === next.role)) {
      throw new AssistantsError('unknown_role', `${next.role} is not a receptionist of this install.`);
    }
    const problem = mixProblem(next);
    if (problem !== null) throw new AssistantsError('bad_mix', `${next.role}: ${problem}.`);
    const stored = new Set(current.assistants.filter((a) => !a.derived).map((a) => a.slug));
    for (const assistant of allowedAssistants(next)) {
      if (!stored.has(assistant) && assistant !== next.role) {
        throw new AssistantsError(
          'unknown_assistant',
          `There is no assistant ${assistant}; add it with cardea assistants set first.`,
        );
      }
    }
    return current.pairings;
  });
}

/** Stores one role's pairing, after `checkPairing`. */
export async function writePairing(
  home: HomePath,
  next: Omit<RolePairing, 'derived'>,
  now = Date.now(),
): Promise<void> {
  await checkPairing(home, next);
  await withRegistry(home, async (store) => {
    const row = await store.get<{ id: string }>('select id from receptionists where slug = ?', [next.role]);
    if (row === undefined)
      throw new AssistantsError('unknown_role', `${next.role} is not a receptionist of this install.`);
    const allowed = allowedAssistants(next).filter((a) => a !== next.defaultAssistant);
    const mix =
      next.mix === undefined
        ? null
        : JSON.stringify({
            weights: next.mix.weights,
            keep_per_contact: next.mix.keepPerContact,
            ...(next.mix.turn === undefined ? {} : { turn: next.mix.turn }),
          });
    await store.run(
      `insert into role_assistants
         (receptionist_id, audience, default_assistant, allowed_json, pick, mix_json, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)
       on conflict (receptionist_id) do update set audience = excluded.audience,
         default_assistant = excluded.default_assistant, allowed_json = excluded.allowed_json,
         pick = excluded.pick, mix_json = excluded.mix_json, updated_at = excluded.updated_at`,
      [
        row.id,
        next.audience,
        next.defaultAssistant,
        JSON.stringify(allowed),
        mix === null ? 'default' : 'mix',
        mix,
        now,
      ],
    );
  });
}

/** The assistant that answers one call for a role, fixed before the first word. */
export interface CallAssistant {
  assistant: Assistant;
  pairing: RolePairing;
  /** Set when what brought the call asked for an assistant this role does not allow; the default answers. */
  refused?: string;
  /** How it was picked (PANT-3359): the default, named by what brought the call, by weight, or met before. */
  from: AssistantFrom;
}

/** What a mixed role needs to pick for one call (PANT-3359). */
export interface MixPick {
  /** The caller's salted contact id; absent when nobody is known, and then the pick is by weight every time. */
  contactId?: string;
  /** The receptionist's own database, where each person's last pick from the mix is kept. */
  picks: Store;
  random?: () => number;
  now?: number;
  /**
   * False keeps the pick only as the one this person met (PANT-3387): a meeting picked at booking is not the
   * contact's next call, so that call picks again and meets the same assistant as `returning`. Default true.
   */
  open?: boolean;
}

/** An open pick older than this belongs to a call that was never recorded; the next call picks again. */
export const OPEN_PICK_MS = 6 * 60 * 60 * 1000;

interface PickRow {
  assistant: string;
  picked_at: number;
  assistant_from: 'mix' | 'returning';
  open: number;
}

/**
 * Picks from a mixed role for one call: the same assistant for every read in the call, the one a person met
 * before when the role keeps it, otherwise one by weight. The pick is written open until the call is recorded.
 */
async function pickFromMix(
  pairing: RolePairing,
  requested: string | undefined,
  mix: MixPick,
): Promise<{ assistant: string; from: AssistantFrom; refused?: string }> {
  const random = mix.random ?? Math.random;
  const now = mix.now ?? Date.now();
  const row =
    mix.contactId === undefined
      ? undefined
      : await mix.picks.get<PickRow>(
          'select assistant, picked_at, assistant_from, open from assistant_picks where contact_id = ?',
          [mix.contactId],
        );
  const weighted = (slug: string): boolean => (pairing.mix?.weights[slug] ?? 0) > 0;
  if (requested === undefined && row !== undefined && row.open === 1 && now - row.picked_at < OPEN_PICK_MS) {
    if (weighted(row.assistant)) return { assistant: row.assistant, from: row.assistant_from };
  }
  const picked = pickAssistant(pairing, {
    ...(requested === undefined ? {} : { requested }),
    ...(row === undefined ? {} : { kept: row.assistant }),
    random,
    now,
  });
  if (mix.contactId !== undefined && (picked.from === 'mix' || picked.from === 'returning')) {
    await mix.picks.run(
      `insert into assistant_picks (contact_id, assistant, picked_at, assistant_from, open) values (?, ?, ?, ?, ?)
       on conflict (contact_id) do update set assistant = excluded.assistant, picked_at = excluded.picked_at,
         assistant_from = excluded.assistant_from, open = excluded.open`,
      [mix.contactId, picked.assistant, now, picked.from, mix.open === false ? 0 : 1],
    );
  }
  return picked;
}

/**
 * The assistant for one call of `role`. `requested` comes only from what brought the call, never from what is
 * said in it. Undefined when the role answers as it always has: its own derived name and character.
 */
export async function assistantForCall(
  home: HomePath,
  role: string,
  requested?: string | { defaultAssistant: string; allowed: string[] },
  mix?: MixPick,
): Promise<CallAssistant | undefined> {
  const found = await readRole(home, role);
  if (found === undefined) return undefined;
  // A line can narrow a mixed role but cannot confer permission to speak for it.
  if (typeof requested === 'object') {
    const own = found.pairing;
    const allowed = requested.allowed.filter((a) => allowedAssistants(own).includes(a));
    const fallback = allowed.includes(requested.defaultAssistant) ? requested.defaultAssistant : allowed[0];
    // None of the line's assistants is allowed any more: the role answers as it does without the line.
    if (fallback !== undefined) {
      const weights = Object.fromEntries(Object.entries(own.mix?.weights ?? {}).filter(([a]) => allowed.includes(a)));
      const { mix: _wide, ...rest } = own;
      found.pairing = {
        ...rest,
        defaultAssistant: fallback,
        allowed,
        ...(own.mix && Object.keys(weights).length > 1 ? { mix: { ...own.mix, weights } } : {}),
      };
    }
    requested = undefined;
  }
  // Without a call to pick for (the carrier's first line, the speech voice, a meeting), a mixed role gives its
  // default: the same every time, never a second draw that could differ from the call's own pick.
  const { mix: _mix, ...unmixed } = found.pairing;
  const picked =
    found.pairing.mix !== undefined && mix !== undefined
      ? await pickFromMix(found.pairing, requested, mix)
      : pickAssistant(unmixed, { ...(requested === undefined ? {} : { requested }), random: Math.random });
  const assistant = found.assistants.find((a) => a.slug === picked.assistant);
  if (assistant === undefined || (assistant.derived && assistant.slug === role)) return undefined;
  return {
    assistant,
    pairing: found.pairing,
    from: picked.from,
    ...(picked.refused === undefined ? {} : { refused: picked.refused }),
  };
}

/**
 * Refuses an assistant `role` does not allow (PANT-3337): what brought a call (the line, an invitation, a desk
 * rule) may name only one of the role's allowed assistants. Checked when the line, invitation or rule is stored;
 * the call checks it again (`assistantForCall`).
 */
function allowedIn(current: AssistantsState, role: string, assistant: string, what: string): void {
  const pairing = current.pairings.find((p) => p.role === role);
  if (pairing === undefined)
    throw new AssistantsError('unknown_role', `${role} is not a receptionist of this install.`);
  if (!allowedAssistants(pairing).includes(assistant)) {
    throw new AssistantsError(
      'not_allowed',
      `${role} does not allow assistant ${assistant}, so ${what} cannot name it; allow it with cardea roles assign ${role} --allow ${assistant} first.`,
    );
  }
}

/** Throws AssistantsError unless `role` allows `assistant`; writes nothing. */
export function checkAllowed(home: HomePath, role: string, assistant: string, what: string): Promise<void> {
  return withRegistry(home, async (store) => allowedIn(await state(home, store), role, assistant, what));
}

/** The same check against an open registry store, for a caller already inside its own transaction. */
export async function checkAllowedIn(
  home: HomePath,
  store: Store,
  wanted: readonly { role: string; assistant: string; what: string }[],
): Promise<void> {
  if (wanted.length === 0) return;
  const current = await state(home, store);
  for (const one of wanted) allowedIn(current, one.role, one.assistant, one.what);
}

/** The assistant the receptionist's line names, or undefined when its calls get the role's default. */
export function readLineAssistant(home: HomePath, role: string): Promise<string | undefined> {
  return withRegistry(home, async (store) => {
    const row = await store.get<{ assistant: string }>(
      `select l.assistant from line_assistants l join receptionists r on r.id = l.receptionist_id where r.slug = ?`,
      [role],
    );
    return row?.assistant;
  });
}

/** Has the receptionist's line name `assistant` (one the role allows), or the role's default again when null. */
export function writeLineAssistant(
  home: HomePath,
  role: string,
  assistant: string | null,
  now = Date.now(),
): Promise<void> {
  return withRegistry(home, async (store) => {
    const row = await store.get<{ id: string }>("select id from receptionists where slug = ? and state != 'removing'", [
      role,
    ]);
    if (row === undefined) throw new AssistantsError('unknown_role', `${role} is not a receptionist of this install.`);
    if (assistant === null) {
      await store.run('delete from line_assistants where receptionist_id = ?', [row.id]);
      return;
    }
    allowedIn(await state(home, store), role, assistant, 'its line');
    await store.run(
      `insert into line_assistants (receptionist_id, assistant, updated_at) values (?, ?, ?)
       on conflict (receptionist_id) do update set assistant = excluded.assistant, updated_at = excluded.updated_at`,
      [row.id, assistant, now],
    );
  });
}
