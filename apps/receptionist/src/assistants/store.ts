// The install's assistants and each role's pairing, in the registry database (`instance.db`) (PANT-3333, D108).
//
// A receptionist with no stored pairing keeps working as it did: its own name (the registry brand) and its own
// installed character are a derived assistant with its slug, locked to it, serving people outside. Nothing is
// written for it until the operator stores an assistant with that slug or pairs the role.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CharacterVoiceSchema } from '../character/format.js';
import { readLibraryCharacter, receptionistCharacterId } from '../character/library.js';
import { characterLibraryMigrated, migrateCharacterLibrary } from '../character/library-migration.js';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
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
      | 'not_allowed',
    message: string,
  ) {
    super(message);
    this.name = 'AssistantsError';
  }
}

async function withRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    await migrateCharacterLibrary(home, store);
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
  const parsed = JSON.parse(row.mix_json) as { weights?: unknown; keep_per_contact?: unknown };
  const weights: Record<string, number> = {};
  if (typeof parsed.weights === 'object' && parsed.weights !== null) {
    for (const [assistant, weight] of Object.entries(parsed.weights)) {
      if (typeof weight === 'number') weights[assistant] = weight;
    }
  }
  return { weights, keepPerContact: parsed.keep_per_contact !== false };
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
      name: row.brand,
      personality: {},
      character: receptionistCharacterId(home, row.slug),
      derived: true,
    }));
  const assistants = [...stored, ...derived].sort((a, b) => a.slug.localeCompare(b.slug));
  return { assistants, pairings };
}

/** Every assistant and every role's pairing, the derived ones included. */
export function readAssistants(home: HomePath): Promise<AssistantsState> {
  return withRegistry(home, (store) => state(home, store));
}

/** The same, or nothing stored when the install has no registry yet: a first setup creates none to read it. */
export function readAssistantsIfAny(home: HomePath): Promise<AssistantsState> {
  return existsSync(join(home, INSTANCE_DB)) ? readAssistants(home) : Promise.resolve({ assistants: [], pairings: [] });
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
    const current = await state(home, store);
    const assistants = [
      ...current.assistants.filter((a) => a.slug !== assistant.slug),
      { ...assistant, derived: false },
    ];
    for (const pairing of current.pairings) {
      const look = mixVoiceProblem(pairing, assistants);
      if (look !== null) throw new AssistantsError('bad_mix', `${pairing.role}: ${look}.`);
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
  });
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
    const look = mixVoiceProblem(next, current.assistants);
    if (look !== null) throw new AssistantsError('bad_mix', `${next.role}: ${look}.`);
    return current.pairings;
  });
}

/**
 * Why the assistants of a role's mix cannot share one call yet (PANT-3359), or null. The voice and the look are
 * chosen before the caller is known (the carrier's first line, the speech voice, a meeting camera), so every
 * assistant in a mix speaks with one voice and wears one character until those follow the per-call pick.
 */
export function mixVoiceProblem(pairing: Pick<RolePairing, 'mix'>, assistants: readonly Assistant[]): string | null {
  if (pairing.mix === undefined) return null;
  const mixed = Object.entries(pairing.mix.weights)
    .filter(([, weight]) => weight > 0)
    .map(([slug]) => assistants.find((a) => a.slug === slug))
    .filter((a): a is Assistant => a !== undefined);
  const first = mixed[0];
  if (first === undefined) return null;
  const voiceOf = (a: Assistant): string => JSON.stringify(a.voice ?? null);
  const odd = mixed.find((a) => a.character !== first.character || voiceOf(a) !== voiceOf(first));
  return odd === undefined
    ? null
    : `${odd.slug} and ${first.slug} differ in voice or character; the assistants in one mix share a voice and a look for now`;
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
        : JSON.stringify({ weights: next.mix.weights, keep_per_contact: next.mix.keepPerContact });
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
  });
  if (mix.contactId !== undefined && (picked.from === 'mix' || picked.from === 'returning')) {
    await mix.picks.run(
      `insert into assistant_picks (contact_id, assistant, picked_at, assistant_from, open) values (?, ?, ?, ?, 1)
       on conflict (contact_id) do update set assistant = excluded.assistant, picked_at = excluded.picked_at,
         assistant_from = excluded.assistant_from, open = 1`,
      [mix.contactId, picked.assistant, now, picked.from],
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
  requested?: string,
  mix?: MixPick,
): Promise<CallAssistant | undefined> {
  const found = await readRole(home, role);
  if (found === undefined) return undefined;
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
