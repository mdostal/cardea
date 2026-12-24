// What a person does in the signed-in browser and nobody else can ask for (D110, PANT-3397): decide a pending
// approval, give the install's model its key, and give one receptionist's carrier, calendar, joiner or channel its
// keys (PANT-3412). None is an operation, so the operator API with a token and
// MCP have no form of them. Trust rules:
// - only a browser session (`ui` token, made with a one-time code from the terminal) gets past the door, from a
//   page of this listener; an API token, the operator token and MCP are refused;
// - an approval is applied through the same port as `cardea approve`, with the session as the approver;
// - what `terminalOnly` names still waits for the terminal, whoever asks;
// - a key arrives in the request body, goes to the secret store, and is in no answer, log line or audit row.
import { randomBytes } from 'node:crypto';
import type { Registry } from '@cardea/conversation';
import { Secret } from '@cardea/conversation';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { GMAIL } from '../../adapters/channel/gmail/settings.js';
import { FLAYR } from '../../adapters/character/flayr.js';
import {
  type FlayrLinkClock,
  type FlayrLinkEnd,
  FlayrLinkError,
  pollFlayrLink,
  startFlayrLink,
} from '../../character/flayr-link.js';
import type { HomePath } from '../../home/resolve.js';
import { extendUiSession } from '../../home/token.js';
import { callerOf } from '../../http/auth.js';
import { slugField } from '../../operations/ops/fields.js';
import { assertReceptionistAllowed, ForbiddenOperationError, OperationError } from '../../operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationServices } from '../../operations/types.js';
import { meetingsOf } from '../../settings/schema.js';
import { receptionistSettings } from '../../settings/service.js';
import { chooseModel, type InstallModel, modelChoices, tryInstallModel } from '../../setup-chat/model.js';
import { hasRegistry } from '../../setup-chat/store.js';
import type { Slug } from '../../store/slug.js';
import { checkFailureLines, checkGuide } from '../../wizard/guide.js';
import { adapterFieldKey } from '../../wizard/plan.js';
import { type KeyField, keyFieldsOf } from '../../wizard/secret-fields.js';
import { LOCAL_VOICE_RULE, LOCAL_VOICE_RULE_VERSION } from '../../wizard/steps/reach.js';
import { apiError } from '../api/errors.js';
import type { PendingApproval } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import { buildUntrustedEnvelope } from '../untrusted.js';
import { BROWSER_OPERATIONS } from './browser-operations.js';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
/** Links the install's Flayr account with a device code (s20-flayr-link, D112). */
export const FLAYR_ROUTE = '/api/v1/ui/flayr';
/** The keys of one adapter one receptionist uses: its carrier, calendar, joiner or a channel (PANT-3412). */
export const KEY_ROUTE = '/api/v1/ui/key';

/**
 * Capabilities whose keys this route never takes: the model has its own route, a rented host and remote backup
 * keep their terminal rules (money, D110), and the Flayr account is linked, not typed.
 */
const NOT_HERE = new Set(['llm', 'host', 'storage']);

/** Admin operations no screen asks for by name, but whose approvals a person meets while setting up. */
const ALSO_IN_THE_BROWSER = new Set([
  'assistants.set',
  'channels.audience',
  'channels.connect',
  'contacts.forget',
  'contacts.identities.link',
  'operator_address.set',
  'outreach.unmark',
  'roles.assign',
  'settings.adapter',
  'trust.promote',
]);

/** One line of printable characters: nothing that could start another line of the secret file. */
const keyValue = z.string().regex(/^[\x21-\x7e]{1,4096}$/);

export const ONLY_AT_THE_TERMINAL = 'This one is approved at a terminal on the machine that runs Cardea.';

/**
 * True when `op` is decided at a terminal only: it needs a code or a key typed there, it is confirmed part by
 * part there, or it is an admin change outside setup (tokens, updates, money, another agent let in).
 */
export function terminalOnly(op: AnyOperation | undefined, input: unknown, services: OperationServices): boolean {
  if (op === undefined || op.terminalCode === true || op.confirm?.batch !== undefined) return true;
  if (op.scopes.includes('admin') && !Object.hasOwn(BROWSER_OPERATIONS, op.name) && !ALSO_IN_THE_BROWSER.has(op.name)) {
    return true;
  }
  const parsed = op.input.safeParse(input);
  return (
    !parsed.success ||
    ((op.terminalSecrets?.(parsed.data, services) ?? []).length > 0 && !keysTypedHere(op, parsed.data)) ||
    (op.terminalOnlyWhen?.(parsed.data) ?? false)
  );
}

/**
 * True when the keys an operation asks at the terminal may be typed in the page instead, as part of approving
 * (PANT-3412): a channel's keys, except Gmail's, whose grant opens a browser on the machine that runs Cardea.
 */
function keysTypedHere(op: AnyOperation, input: unknown): boolean {
  const { adapter } = input as { adapter?: unknown };
  return op.name === 'channels.connect' && typeof adapter === 'string' && adapter !== GMAIL;
}

/** The keys an approval may carry, typed by the person who approves it; each name as the operation expects it. */
const approvalKeysField = z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/), keyValue);

const approvalBody = z.union([
  z.strictObject({
    id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
    decision: z.enum(['show', 'refuse']),
  }),
  z.strictObject({
    id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
    decision: z.literal('approve'),
    keys: approvalKeysField.optional(),
  }),
]);

const modelBody = z.union([
  z.strictObject({}),
  z.strictObject({
    adapter: z.string().min(1).max(100),
    settings: z.record(z.string().max(64), z.union([z.string().max(500), z.boolean()])).default({}),
    keys: z.record(z.string().max(64), keyValue).default({}),
  }),
]);

/** `{ receptionist, adapter }` asks which keys it takes; with `keys` it stores them. */
const keyBody = z.strictObject({
  receptionist: slugField,
  adapter: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*\.[a-z0-9][a-z0-9.-]*$/)
    .max(100),
  keys: z.record(z.string().regex(/^[A-Za-z0-9_]{1,64}$/), keyValue).optional(),
});

/** `{}` starts a link, `{ id }` reads how the started one stands. */
const flayrBody = z.union([z.strictObject({}), z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) })]);

type FlayrLinkState = 'waiting' | FlayrLinkEnd | 'failed';

/** Waits like a timer that never holds the process open and ends at once when the link is stopped. */
function stoppableClock(signal: AbortSignal): FlayrLinkClock {
  return {
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref();
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      }),
  };
}

export type SaveModel = (
  home: HomePath,
  choice: InstallModel,
  keys: ReadonlyMap<string, string>,
  surface: 'api',
) => Promise<void>;

/** Stores one receptionist's keys for one adapter: every key or none (`settings/adapter-keys.ts`). */
export type SaveAdapterKeys = (
  home: HomePath,
  slug: string,
  adapterId: string,
  keys: ReadonlyMap<string, string>,
) => Promise<void>;

export interface PersonRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  ops: OperationRegistry;
  /** Stores the install's model and its key. Handed in by `core/main.ts`: only settings/ writes settings. */
  saveModel: SaveModel;
  /** Stores one receptionist's adapter keys. Handed in by `core/main.ts` for the same reason. */
  saveKeys: SaveAdapterKeys;
  services: OperationServices;
  env: Record<string, string | undefined>;
  /** Asks a provider whether a typed key works; a test stands in for the provider. */
  fetch?: typeof globalThis.fetch;
}

export function registerPersonRoutes(app: FastifyInstance, deps: PersonRouteDeps): void {
  const { home, ops, services } = deps;
  const port = createTerminalApprovals({ home, ops, services });
  /** Approvals being decided now: a second click while the first still runs applies nothing twice. */
  const deciding = new Set<string>();
  /** The install's one Flayr link in progress; a new start stops the one before. Holds no key. */
  let flayrLink: { id: string; state: FlayrLinkState; stop: AbortController } | undefined;
  app.addHook('onClose', async () => flayrLink?.stop.abort());

  /** The signed-in browser session that may change things, or `undefined` once the refusal was sent. */
  function person(request: FastifyRequest, reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const caller = callerOf(request);
    if (caller?.kind === 'ui' && caller.scopes.includes('write') && isSameOrigin(request, deps.policy)) return caller;
    void apiError(reply, 'forbidden');
    return undefined;
  }

  const reachesAll = (reach: readonly string[], slugs: readonly string[]) =>
    slugs.every((slug) => reach.includes(slug));

  /** True when the session may decide it: all of the install, or the one receptionist it is about. */
  function mayDecide(
    caller: { receptionists: readonly string[] },
    pending: PendingApproval,
    op: AnyOperation,
    input: unknown,
    slugs: readonly string[],
  ): boolean {
    if (reachesAll(caller.receptionists, slugs)) return true;
    if (pending.receptionistSlug === null || !caller.receptionists.includes(pending.receptionistSlug)) return false;
    try {
      assertReceptionistAllowed(op, input, { receptionists: [...caller.receptionists] });
      return true;
    } catch (error) {
      if (error instanceof ForbiddenOperationError) return false;
      throw error;
    }
  }

  /**
   * The key boxes a pending change shows to the person approving it (PANT-3412), named as the operation reads
   * them: a Settings change of a carrier, calendar, joiner or channel asks the keys its adapter does not hold
   * yet; a channel connected in the page asks the channel's keys. Anything else asks none here.
   */
  async function approvalKeys(op: AnyOperation, input: unknown): Promise<KeyField[]> {
    const registry: Registry | undefined = services.wizard?.registry;
    const parsed = op.input.safeParse(input);
    if (registry === undefined || !parsed.success) return [];
    const given = parsed.data as Record<string, unknown>;
    if (op.name === 'channels.connect' && keysTypedHere(op, given)) {
      const adapter = registry.get(String(given.adapter));
      const declared = new Set((op.terminalSecrets?.(given, services) ?? []).map((field) => field.name));
      return adapter === undefined ? [] : keyFieldsOf(adapter).filter((field) => declared.has(field.name));
    }
    if (op.name !== 'settings.wizard') return [];
    const capability = given.capability;
    const slug = given.slug as Slug;
    if (typeof capability !== 'string' || capability === 'phone' || NOT_HERE.has(capability)) return [];
    const read = await receptionistSettings(home, slug);
    const chosen =
      given.adapter ??
      given[`adapters.${capability}`] ??
      (read.ok ? read.settings.document.adapters[capability]?.id : undefined);
    const adapter = typeof chosen === 'string' ? registry.get(chosen) : undefined;
    if (adapter === undefined || adapter.id === FLAYR || NOT_HERE.has(adapter.capability)) return [];
    const present = services.wizard?.secretPresent;
    const fields: KeyField[] = [];
    for (const field of keyFieldsOf(adapter)) {
      if (present !== undefined && (await present(home, { slug, adapterId: adapter.id, name: field.name }))) continue;
      fields.push({ ...field, name: adapterFieldKey(adapter.id, field.name) });
    }
    return fields;
  }

  app.post(APPROVAL_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = approvalBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    const { id, decision } = body.data;
    const pending = (await port.list()).find((one) => one.id === id);
    if (pending === undefined)
      return apiError(reply, 'invalid_input', 'It was already decided, or it ran out of time.');
    const input: unknown = JSON.parse(pending.inputJson);
    const op = ops.get(pending.operation);
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (op !== undefined && !mayDecide(caller, pending, op, input, slugs)) return apiError(reply, 'forbidden');
    if (op === undefined) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
    if (decision === 'show') {
      const only = terminalOnly(op, input, services);
      return {
        summary: pending.summary,
        details: only ? [] : (op.approvalDetails?.(op.input.parse(input) as never) ?? []),
        terminal_only: only,
        // Boxes only, never a value: a key typed here goes with Approve and is not kept with the request.
        keys: only ? [] : await approvalKeys(op, input),
      };
    }
    if (deciding.has(id)) return apiError(reply, 'invalid_input', 'This is being applied now.');
    deciding.add(id);
    try {
      if (decision === 'refuse') {
        const refused = await port.refuse(id, caller.id);
        return refused.ok ? { refused: true } : apiError(reply, 'invalid_input', refused.message);
      }
      if (terminalOnly(op, input, services)) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
      const typed = Object.entries(body.data.decision === 'approve' ? (body.data.keys ?? {}) : {});
      const asked = await approvalKeys(op, input);
      const unknown = typed.find(([name]) => !asked.some((field) => field.name === name));
      if (unknown !== undefined)
        return apiError(reply, 'invalid_input', `This change takes no key named ${unknown[0]}.`);
      const missing = asked.find((field) => field.required && !typed.some(([name]) => name === field.name));
      if (missing !== undefined) return apiError(reply, 'invalid_input', `Type the ${missing.label} first.`);
      const secrets = new Map(typed.map(([name, value]) => [name, Secret.of(value)] as const));
      const result = await port.approve(id, caller.id, secrets.size > 0 ? { secrets } : {});
      if (!result.ok) return apiError(reply, 'invalid_input', result.message);
      // Somebody who reached the whole install goes on to what they just made.
      if (reachesAll(caller.receptionists, slugs)) {
        for (const row of await services.listReceptionists(home)) extendUiSession(home, caller.id, row.slug);
      }
      return buildUntrustedEnvelope(op.output, result.output, {
        ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
      });
    } catch (error) {
      if (error instanceof OperationError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    } finally {
      deciding.delete(id);
    }
  });

  app.post(MODEL_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const registry: Registry | undefined = services.wizard?.registry;
    if (registry === undefined || !hasRegistry(home)) return apiError(reply, 'unsupported_surface');
    const body = modelBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look like a key. Copy it again.');
    // One key for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if (!('adapter' in body.data)) return { providers: modelChoices(registry) };
    const chosen = chooseModel(registry, body.data.adapter, body.data.settings, new Set(Object.keys(body.data.keys)));
    if (!chosen.ok) return apiError(reply, 'invalid_input', chosen.message);
    await deps.saveModel(home, chosen.choice, new Map(Object.entries(body.data.keys)), 'api');
    const failure = await tryInstallModel(home, registry, deps.env, chosen.choice);
    return failure === undefined ? { stored: true, answers: true } : { stored: true, answers: false, problem: failure };
  });

  /** The adapter `slug` uses for `adapterId`, when it takes keys here: chosen, connected without an account, or a joiner. */
  async function adapterInUse(registry: Registry, slug: Slug, adapterId: string) {
    const adapter = registry.get(adapterId);
    if (adapter === undefined || adapter.id === FLAYR || NOT_HERE.has(adapter.capability)) return undefined;
    const read = await receptionistSettings(home, slug);
    if (!read.ok) return undefined;
    const { document } = read.settings;
    const chosen = document.adapters[adapter.capability];
    if (chosen?.id === adapter.id) return { adapter, settings: chosen.settings };
    const channel = document.channels?.find((one) => one.id === adapter.id && one.account === undefined);
    if (channel !== undefined) return { adapter, settings: channel.settings };
    const joiner = meetingsOf(document).joiners.find((one) => one.id === adapter.id);
    if (joiner !== undefined) return { adapter, settings: joiner.settings };
    // Browser voice held beside the phone's runtime (the wizard's `local_voice` block): its speech key (PANT-3415).
    const local = document.response_rules[LOCAL_VOICE_RULE] as Record<string, unknown> | undefined;
    if (local?.version !== LOCAL_VOICE_RULE_VERSION || local.enabled !== true || local.adapter !== adapter.id) {
      return undefined;
    }
    const settings = typeof local.settings === 'object' && local.settings !== null ? local.settings : {};
    return { adapter, settings: settings as Record<string, unknown> };
  }

  // A key arrives here, is checked with the provider where the adapter can ask, and goes to the receptionist's
  // secret store. No answer holds it; a refused key stores nothing and says why, so it is typed again in place.
  app.post(KEY_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const registry: Registry | undefined = services.wizard?.registry;
    if (registry === undefined) return apiError(reply, 'unsupported_surface');
    const body = keyBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look like a key. Copy it again.');
    const slug = body.data.receptionist;
    if (!caller.receptionists.includes(slug)) return apiError(reply, 'forbidden');
    const used = await adapterInUse(registry, slug, body.data.adapter);
    if (used === undefined) return apiError(reply, 'invalid_input', 'This receptionist takes no keys for that here.');
    const { adapter } = used;
    const fields = keyFieldsOf(adapter);
    if (body.data.keys === undefined) return { adapter: adapter.id, title: adapter.title, keys: fields };
    const typed = Object.entries(body.data.keys);
    const named = new Set(fields.map((field) => field.name));
    const unknown = typed.find(([name]) => !named.has(name));
    if (unknown !== undefined)
      return apiError(reply, 'invalid_input', `${adapter.title} takes no key named ${unknown[0]}.`);
    if (typed.length === 0) return apiError(reply, 'invalid_input', 'Type the key first.');
    let checked = false;
    let note: string | undefined;
    if (adapter.guide !== undefined) {
      const known = Object.fromEntries(
        Object.entries(used.settings).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
      const result = await checkGuide(adapter.guide, { ...known, ...body.data.keys }, deps.fetch);
      // A refused key is typed again; a provider that could not be asked (redo 0) does not stop the person.
      if (result?.ok === false && result.redo > 0) {
        return apiError(reply, 'invalid_input', checkFailureLines(adapter.guide, result).join(' '));
      }
      checked = result?.ok === true;
      if (result?.ok === false) note = result.reason;
    }
    try {
      await deps.saveKeys(home, slug, adapter.id, new Map(typed));
    } catch {
      // The store's own message is not passed on: it is about the value.
      return apiError(reply, 'invalid_input', 'That key cannot be kept: it holds a character a key never has.');
    }
    return note === undefined ? { stored: true, checked } : { stored: true, checked, note };
  });

  // The key goes from Flayr to the install's secret store inside the poll; no answer here holds it.
  app.post(FLAYR_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = flayrBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    // One account for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if ('id' in body.data) {
      if (flayrLink?.id !== body.data.id) return apiError(reply, 'invalid_input', 'This link ended. Start again.');
      return { state: flayrLink.state };
    }
    flayrLink?.stop.abort();
    flayrLink = undefined;
    let grant: Awaited<ReturnType<typeof startFlayrLink>>;
    try {
      grant = await startFlayrLink(home);
    } catch (error) {
      if (error instanceof FlayrLinkError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    }
    const link = {
      id: randomBytes(18).toString('base64url'),
      state: 'waiting' as FlayrLinkState,
      stop: new AbortController(),
    };
    flayrLink = link;
    pollFlayrLink(home, grant, stoppableClock(link.stop.signal), link.stop.signal).then(
      (end) => {
        link.state = end;
      },
      () => {
        link.state = 'failed';
      },
    );
    return {
      id: link.id,
      user_code: grant.code.user_code,
      verification_uri: grant.code.verification_uri,
      verification_uri_complete: grant.code.verification_uri_complete,
      expires_at: new Date(grant.code.expires_at).toISOString(),
    };
  });
}
