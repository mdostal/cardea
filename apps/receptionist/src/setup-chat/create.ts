// Create (PANT-3394): makes the assistants and receptionists of the draft, the way the browser wizard does. Each
// role goes through `receptionist.add` with the wizard's own answers, so its gate decides (D41): a role for people
// outside is made at once; one for the team, or one that puts an assistant on both sides of the wall, becomes a
// pending approval, and so does the manner of an assistant. Answering outside callers stays off and nothing is
// recorded. It may run again: what is there is left alone, and only what is missing is made or asked for.
import { type Assistant, ROLE_TEMPLATES, type RolePairing, wallCrossings, wallWarning } from '../assistants/model.js';
import { readAssistants, writeAssistant, writePairing } from '../assistants/store.js';
import { suggestVoices, voiceProviderFor } from '../assistants/voice-suggest.js';
import { isApprovalRequired } from '../control/approvals/gate.js';
import { withApprovalsStore } from '../control/approvals/store.js';
import { extendUiSession } from '../home/token.js';
import { nameInText, voiceCompany } from '../operations/ops/plain-words.js';
import { receptionistAddOperation } from '../operations/ops/receptionist.js';
import { NOT_RECORDED, setupRequest } from '../operations/ops/setup.js';
import { OperationError, RefusedOperationError } from '../operations/registry.js';
import type { OperationContext } from '../operations/types.js';
import { SETUP_STOPPED } from '../wizard/runner.js';
import { freeShortName, shortNameFrom } from '../wizard/short-name.js';
import { type DraftAssistant, type DraftRole, missingFor, type RoleKind, type SetupDraft } from './draft.js';
import { modelAnswers } from './model.js';
import type { SetupChats } from './service.js';
import { type MadeItem, type SetupChat, updateChat } from './store.js';

/** Where one part of the draft stands. */
export interface MadeState {
  id: string;
  what: 'assistant' | 'role';
  slug: string;
  /** `partly`: it is there, and choosing Create again adds the rest. `not_made`: refused, or the approval ran out. */
  state: 'made' | 'partly' | 'waiting' | 'not_made';
  approval?: string;
}

const template = (kind: RoleKind) => ROLE_TEMPLATES.find(({ id }) => id === kind) as (typeof ROLE_TEMPLATES)[number];
const SUFFIX: Readonly<Record<RoleKind, string>> = {
  'external-receptionist': 'front desk',
  'general-screener': 'screener',
  sales: 'sales',
  'internal-assistant': 'team',
};

/** The manner and character somebody chose; a guess is left out, and the usual manner then stands. */
function manner(one: DraftAssistant): Assistant['personality'] {
  return {
    ...(one.manner === undefined || one.manner.source === 'assumed' ? {} : { tone: one.manner.value }),
    ...(one.character === undefined || one.character.source === 'assumed' ? {} : { bio: one.character.value }),
  };
}

const wears = (stored: Assistant | undefined, one: DraftAssistant): boolean => {
  const wanted = manner(one);
  return (
    stored !== undefined &&
    (wanted.tone === undefined || stored.personality.tone === wanted.tone) &&
    (wanted.bio === undefined || stored.personality.bio === wanted.bio)
  );
};

/** What became of everything Create made or asked for, as it is now. */
export async function madeStates(ctx: OperationContext, chat: SetupChat): Promise<MadeState[]> {
  if (Object.keys(chat.made).length === 0) return [];
  const [rows, { assistants, pairings }] = await Promise.all([
    ctx.services.listReceptionists(ctx.home),
    readAssistants(ctx.home),
  ]);
  const pending = new Set(
    await withApprovalsStore(ctx.home, async (store) => (await store.listPending()).map(({ id }) => id)),
  );
  const waits = (item: MadeItem) => item.approval !== undefined && pending.has(item.approval);
  const states: MadeState[] = [];
  const add = (id: string, what: MadeState['what'], item: MadeItem, there: boolean, whole: boolean) => {
    const waiting = waits(item);
    states.push({
      id,
      what,
      slug: item.slug,
      state: there && whole ? 'made' : waiting ? 'waiting' : there ? 'partly' : 'not_made',
      ...(waiting && !(there && whole) ? { approval: item.approval as string } : {}),
    });
  };
  for (const one of chat.draft.assistants) {
    const item = chat.made[one.id];
    if (item === undefined) continue;
    const stored = assistants.find((known) => known.slug === item.slug && !known.derived);
    add(one.id, 'assistant', item, stored !== undefined, wears(stored, one));
  }
  for (const role of chat.draft.roles) {
    const item = chat.made[role.id];
    if (item === undefined) continue;
    const there = rows.some((row) => row.slug === item.slug && row.state === 'ready');
    const pairing = pairings.find((known) => known.role === item.slug);
    const held = role.assistants.every((id) => {
      const slug = chat.made[id]?.slug;
      return slug !== undefined && (pairing?.defaultAssistant === slug || pairing?.allowed.includes(slug) === true);
    });
    add(role.id, 'role', item, there, held);
  }
  return states;
}

/** True once every assistant and role of the draft is there. */
export const allMade = (draft: SetupDraft, states: readonly MadeState[]): boolean =>
  states.length > 0 &&
  [...draft.assistants, ...draft.roles].every(({ id }) =>
    states.some((state) => state.id === id && state.state === 'made'),
  );

/**
 * Somebody who signed in again while something waits for approval gets what is approved next. Only for a caller that
 * reaches the whole install now, which the operation checks first.
 */
export async function takeOver(ctx: OperationContext, chat: SetupChat): Promise<SetupChat> {
  const { receptionists, tokenId } = ctx;
  if (receptionists === undefined || tokenId === undefined) return chat;
  const waiting = (await madeStates(ctx, chat)).filter(
    ({ id, state }) => state === 'waiting' && chat.made[id]?.by !== tokenId,
  );
  if (waiting.length === 0) return chat;
  return (await updateChat(ctx.home, chat.id, (current) => {
    for (const { id } of waiting) {
      const item = current.made[id];
      if (item !== undefined) current.made[id] = { ...item, by: tokenId };
    }
  })) as SetupChat;
}

/** Makes what the draft holds, or asks for it. Returns the chat as stored afterwards. */
export async function createFromDraft(ctx: OperationContext, chats: SetupChats, given: SetupChat): Promise<SetupChat> {
  const missing = missingFor(given.draft);
  if (missing.length > 0) {
    throw new RefusedOperationError(`The draft still needs ${missing.join(', ')}. Say it in the chat or type it in.`);
  }
  const choice = await chats.choice(ctx.home);
  if (choice === undefined) {
    throw new RefusedOperationError(
      'Your assistants need a model to think with. Choose one on this page, or run cardea setup model at the terminal, then choose Create again.',
    );
  }
  const { draft } = given;
  const before = new Map((await madeStates(ctx, given)).map((state) => [state.id, state]));
  const made: Record<string, MadeItem> = structuredClone(given.made);
  const keep = async (): Promise<SetupChat> =>
    (await updateChat(ctx.home, given.id, (chat) => {
      chat.made = made;
    })) as SetupChat;
  const by = ctx.receptionists !== undefined && ctx.tokenId !== undefined ? { by: ctx.tokenId } : {};
  const company = draft.company?.value ?? 'our office';

  // Short names first, so that nothing chosen below changes when Create runs again.
  const taken = async (): Promise<string[]> => [
    ...(await ctx.services.listReceptionists(ctx.home)).map((row) => String(row.slug)),
    ...(await readAssistants(ctx.home)).assistants.map((one) => one.slug),
    ...Object.values(made).map((item) => item.slug),
  ];
  const slugFor = async (name: string, fallback: string): Promise<string> =>
    freeShortName(shortNameFrom(name) ?? fallback, await taken()) ?? fallback;
  // Roles for people outside come first: they need no approval, and one of them can be tried right away.
  const inside = (role: DraftRole) => template(role.kind?.value as RoleKind).audience === 'inside';
  const roles = [...draft.roles].sort((a, b) => Number(inside(a)) - Number(inside(b)));
  // Each answers for the company under its plain name; only the short name says which role it is.
  const names = new Map(
    roles.map((role, index) => [role.id, index === 0 ? company : `${company} ${SUFFIX[role.kind?.value as RoleKind]}`]),
  );
  for (const role of roles)
    made[role.id] ??= { slug: await slugFor(names.get(role.id) as string, 'front-desk'), ...by };
  for (const one of draft.assistants)
    made[one.id] ??= { slug: await slugFor(one.name?.value ?? '', 'assistant'), ...by };
  await keep();

  const slugOf = (id: string): string => (made[id] as MadeItem).slug;
  const nameOf = (id: string): string => draft.assistants.find((one) => one.id === id)?.name?.value ?? id;
  const request = async (
    id: string,
    wanted: { operation: string; slug: string | null; input: unknown; summary: string },
  ) => {
    const pending = await withApprovalsStore(ctx.home, (store) =>
      store.request({
        operation: wanted.operation,
        receptionistSlug: wanted.slug,
        input: wanted.input,
        summary: wanted.summary,
        surface: ctx.via,
      }),
    );
    made[id] = { ...(made[id] as MadeItem), approval: pending.id };
    await keep();
  };
  /** Stores an assistant by its name alone, as setup does; its manner waits for a person. */
  const named = async (id: string): Promise<void> => {
    const { assistants } = await readAssistants(ctx.home);
    if (assistants.some((known) => known.slug === slugOf(id) && !known.derived)) return;
    await writeAssistant(ctx.home, { slug: slugOf(id), name: nameOf(id), personality: {}, character: null });
  };

  for (const role of roles) {
    const state = before.get(role.id)?.state;
    if (state === 'made' || state === 'waiting') continue;
    const slug = slugOf(role.id);
    const [first, ...others] = role.assistants as [string, ...string[]];
    if (state !== 'partly') {
      const kind = role.kind?.value as RoleKind;
      const answers = {
        slug,
        brand: company,
        blurb: role.job?.value ?? template(kind).about,
        'assistant.mode': 'shared',
        'assistant.slug': slugOf(first),
        'assistant.name': nameOf(first),
        'role.template': kind,
        'role.assistant': slugOf(first),
        ...NOT_RECORDED,
        ...modelAnswers(chats.registry, choice),
      };
      const input = receptionistAddOperation.input.parse(answers);
      if (await isApprovalRequired(receptionistAddOperation, input, { home: ctx.home, services: ctx.services })) {
        const check = { home: ctx.home, services: ctx.services };
        const summary = (await receptionistAddOperation.approvalSummary?.(input, check)) ?? `Create ${slug}.`;
        await request(role.id, { operation: 'receptionist.add', slug, input, summary });
        continue;
      }
      const { keysLater: _, ...base } = setupRequest(ctx, answers);
      const result = await ctx.services.createReceptionist(ctx.home, { ...base, keysLater: true });
      if (!result.ok) {
        if (result.reason.startsWith(SETUP_STOPPED)) throw new RefusedOperationError(result.reason);
        throw new OperationError(result.reason);
      }
    }
    if (others.length === 0) continue;
    for (const id of others) await named(id);
    const { pairings } = await readAssistants(ctx.home);
    const pairing: RolePairing = {
      role: slug,
      audience: template(role.kind?.value as RoleKind).audience,
      defaultAssistant: slugOf(first),
      allowed: others.map(slugOf),
      derived: false,
    };
    const crossings = wallCrossings(pairing, pairings);
    if (crossings.length === 0) {
      await writePairing(ctx.home, pairing);
      continue;
    }
    await request(role.id, {
      operation: 'roles.assign',
      slug: null,
      input: {
        role: slug,
        audience: pairing.audience,
        default_assistant: pairing.defaultAssistant,
        allowed: pairing.allowed,
      },
      summary: `Let ${others.map(nameOf).join(', ')} also do ${slug}. ${wallWarning(slug, crossings)}`,
    });
  }

  // Each assistant gets a voice of its own, suggested from its manner, so no two sound the same (PANT-3518).
  const known = (await readAssistants(ctx.home)).assistants;
  const ours = new Set(draft.assistants.map((one) => slugOf(one.id)));
  const voices = suggestVoices(
    voiceProviderFor(choice.adapter),
    draft.assistants.map((one) => ({ manner: one.manner?.value })),
    known.filter((other) => !ours.has(other.slug)).flatMap((other) => other.voice?.voice ?? []),
  );
  const pending = new Set(
    await withApprovalsStore(ctx.home, async (store) => (await store.listPending()).map(({ id }) => id)),
  );
  for (const [at, one] of draft.assistants.entries()) {
    const state = before.get(one.id)?.state;
    if (state === 'waiting') continue;
    const stored = (await readAssistants(ctx.home)).assistants.find((known) => known.slug === slugOf(one.id));
    const asked = made[one.id]?.approval;
    if (asked !== undefined && pending.has(asked)) continue;
    // A voice is offered once: one a person turned down is not asked for again.
    const voiced = stored?.voice?.voice !== undefined || asked !== undefined;
    if (stored !== undefined && !stored.derived && wears(stored, one) && voiced) continue;
    const suggested = voices[at];
    const voice =
      voiced || suggested === undefined ? {} : { voice_provider: suggested.provider, voice: suggested.voice };
    const wanted = manner(one);
    // Its role is still waiting and nothing of its own is asked for: approving the role makes it.
    const own = Object.keys(wanted).length > 0 || voice.voice !== undefined;
    if (!own && draft.roles.some((role) => role.assistants[0] === one.id)) continue;
    await request(one.id, {
      operation: 'assistants.set',
      slug: null,
      input: { assistant: slugOf(one.id), name: nameOf(one.id), ...wanted, ...voice },
      summary: soundsLike(nameOf(one.id), wanted, voice),
    });
  }

  const states = await madeStates(ctx, await keep());
  if (ctx.receptionists !== undefined && ctx.tokenId !== undefined) {
    // The browser that asked for a receptionist reaches it, as after the wizard.
    for (const state of states) {
      if (state.what !== 'role' || made[state.id]?.by !== ctx.tokenId) continue;
      if (state.state === 'made' || state.state === 'partly') extendUiSession(ctx.home, ctx.tokenId, state.slug);
    }
  }
  return (await updateChat(ctx.home, given.id, (chat) => {
    if (allMade(chat.draft, states)) chat.state = 'done';
  })) as SetupChat;
}

/** `Robin: how it sounds. Voice: Nova, from OpenAI. Manner: "Warm and brief."` */
function soundsLike(
  name: string,
  wanted: { tone?: string | undefined; bio?: string | undefined },
  voice: { voice?: string | undefined; voice_provider?: string | undefined },
): string {
  const parts = [`${nameInText(name)}: how it sounds.`];
  if (voice.voice !== undefined && voice.voice_provider !== undefined) {
    const label = `${voice.voice.charAt(0).toUpperCase()}${voice.voice.slice(1)}`;
    parts.push(`Voice: ${label}, from ${voiceCompany(voice.voice_provider)}.`);
  }
  if (wanted.tone !== undefined) parts.push(`Manner: ${JSON.stringify(wanted.tone)}.`);
  if (wanted.bio !== undefined) parts.push(`About it: ${JSON.stringify(wanted.bio)}.`);
  return parts.join(' ');
}
