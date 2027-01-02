// What the composition root (core/main.ts) wires around the registry and the resolver: the adapter
// choice of this version, the per-home access to scopes, secrets and the audit, and the functions
// behind `adapters list`, `adapters show`, `adapters check` and the adapter part of `doctor`.
// This module is handed the registry and the resolver; only core/main.ts builds them (B4.12).
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AdapterDescriptor,
  createScope,
  INSTALL_SCOPE,
  type LlmAdapter,
  type MemoryCapability,
  type Registry,
  type ResolveResult,
  type Resolver,
  type ResolverChoice,
  type Scope,
  type ScopedSecrets,
  type ScopeStorage,
  Secret,
  type SecretBackend,
  secretKey,
} from '@cardea/conversation';
import { z } from 'zod';
import { CALENDAR_CALCOM_ID, CalcomSettingsSchema, calcomAddressProblem } from '../adapters/calendar/calcom/index.js';
import { CALENDAR_CALDAV_ID, CaldavSettingsSchema, caldavAddressProblem } from '../adapters/calendar/caldav/index.js';
import { CALENDAR_ICS_FEED_ID, ICS_FEED_SECRET_NAME, parseFeedUrl } from '../adapters/calendar/ics-feed/index.js';
import { MEMORY_BUILTIN_ID } from '../adapters/memory/builtin/index.js';
import { checkCircleback, circleback } from '../adapters/notes-source/circleback.js';
import { plannedCapabilities, plannedFor } from '../adapters/planned.js';
import { openSecretBackend } from '../adapters/secret-backend.js';
import { SECRETS_LOCAL_ID } from '../adapters/secrets-local.js';
import { speechFindings } from '../adapters/voice-runtime/livekit/descriptor.js';
import { LIVEKIT_RUNTIME_ID } from '../adapters/voice-runtime/livekit/runtime.js';
import { NO_EVENT_TYPE, withDefaultEventType } from '../booking/event-type.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import { CalendarReadError } from '../contracts/calendar.js';
import { writeAudit } from '../log/audit.js';
import type { Logger } from '../log/logger.js';
import type {
  AdapterCheckFinding,
  AdapterCheckResult,
  AdapterDetails,
  AdapterListEntry,
  AdapterServices,
} from '../operations/types.js';
import { bookingOf, meetingsOf } from '../settings/schema.js';
import { receptionistSettings } from '../settings/service.js';
import { spokenName } from '../store/answers-for.js';
import { type ReceptionistStore, ReceptionistStores } from '../store/receptionist-store.js';
import { type HomePath, parseSlug, type Slug } from '../store/slug.js';
import { createSqliteScopeStorage, hasAdapterStorage, linkScopeStorage } from '../store/storage.js';
import { INSTANCE_DB, openSystemStore, type ReceptionistRow, type SystemStore } from '../store/system-store.js';
import { chooseAdapterCommand, chooseCapabilityCommand } from './adapter-choice.js';
import { type AdapterDoctorTarget, type AdapterFinding, allAdapterFindings, inspectAdapter } from './doctor.js';
import { memorySelfTest } from './memory.js';
import { adapterSecrets } from './model-key.js';
import { scopeFor as scopeDir } from './scopes.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The capability whose adapter no command, setting or caller can change (B4.16). */
export const SECRETS_CAPABILITY = 'secrets';

/** The name `adapters check` sets, reads back and deletes; an adapter opts in by declaring it. */
export const PROBE_SECRET = 'PROBE';

/** What one scope has configured for one capability, or null. */
export type ChooseAdapter = (
  scopeId: string,
  capability: string,
) => ResolverChoice | null | Promise<ResolverChoice | null>;

const FIXED_SECRETS_CHOICE: ResolverChoice = Object.freeze({
  adapterId: SECRETS_LOCAL_ID,
  settings: Object.freeze({}),
  revision: 1,
});

// The install listing shows defaults. Each receptionist uses its own stored settings.
export const chooseAdapter: ChooseAdapter = (scopeId, capability) => {
  if (capability === SECRETS_CAPABILITY) return FIXED_SECRETS_CHOICE;
  if (scopeId === INSTALL_SCOPE && capability === 'memory')
    return { adapterId: MEMORY_BUILTIN_ID, settings: {}, revision: 1 };
  return null;
};

/** Wraps a choice so `secrets` is always `secrets.local`, whatever the inner choice says. */
export function withFixedSecrets(inner: ChooseAdapter): ChooseAdapter {
  return (scopeId, capability) =>
    capability === SECRETS_CAPABILITY ? FIXED_SECRETS_CHOICE : inner(scopeId, capability);
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One instance home as the adapters see it: scopes, secrets, receptionists and the audit. */
export interface HomeAccess {
  readonly home: HomePath;
  /** The registered receptionist, or undefined. Throws, naming the fix, when the home has no instance. */
  receptionist(slug: string): Promise<ReceptionistRow | undefined>;
  receptionists(): Promise<ReceptionistRow[]>;
  /** One receptionist's own file; open until this access closes. */
  storeOf(slug: Slug): Promise<ReceptionistStore>;
  /** The handle the resolver creates one adapter with in one receptionist. */
  scopeFor(scopeId: string, adapter: AdapterDescriptor<string>): Promise<Scope>;
  /** One adapter's secrets in one receptionist: declared names only. */
  secretsFor(
    scopeId: string,
    adapter: Pick<AdapterDescriptor<string>, 'id' | 'secrets'>,
    onInstallDefaultUse?: (name: string) => void,
  ): ScopedSecrets;
  /** What the adapter's doctor check needs. Creates the adapter's own directory when missing. */
  doctorTarget(row: ReceptionistRow, adapter: AdapterDescriptor<string>): AdapterDoctorTarget;
  /** The resolver's selection hook: writes one `adapter_selected` audit row, without blocking the caller. */
  onSelect(scopeId: string, capability: string, sessionId: string, adapterId: string): void;
  /** Resolves when every audit row started so far is written or has failed. */
  settled(): Promise<void>;
  /** Closes what is open of one receptionist's file once its audit rows are written; the others stay open. */
  release(slug: Slug): Promise<void>;
  close(): Promise<void>;
}

/** Opens nothing until it is needed; the registry and the receptionist files open on first use. */
export function openHomeAccess(opts: { home: HomePath; env: Env; logger?: Logger }): HomeAccess {
  const { home, env, logger } = opts;
  const backend: SecretBackend = openSecretBackend({ home, env });
  const pending = new Set<Promise<void>>();
  let registry: Promise<SystemStore> | undefined;
  let stores: Promise<ReceptionistStores> | undefined;

  const openRegistry = (): Promise<SystemStore> => {
    if (registry === undefined) {
      const opening = (async () => {
        try {
          lstatSync(join(home, INSTANCE_DB));
        } catch {
          // Opening would create the registry: a check must not initialise a home.
          throw new Error(`${home} holds no Cardea instance; run cardea init`);
        }
        return openSystemStore(home);
      })();
      opening.catch(() => {
        if (registry === opening) registry = undefined;
      });
      registry = opening;
    }
    return registry;
  };

  const openStores = (): Promise<ReceptionistStores> => {
    stores ??= openRegistry().then((system) => new ReceptionistStores(home, system));
    return stores;
  };

  const receptionist = async (slug: string): Promise<ReceptionistRow | undefined> => {
    const parsed = parseSlug(slug);
    if (!parsed.ok) throw new Error(parsed.reason);
    return (await openRegistry()).getReceptionist(parsed.slug);
  };

  const secretsFor: HomeAccess['secretsFor'] = (scopeId, adapter, onInstallDefaultUse) =>
    adapterSecrets({
      scopeId,
      adapterId: adapter.id,
      specs: adapter.secrets,
      backend,
      ...(onInstallDefaultUse ? { onInstallDefaultUse } : {}),
    });

  const selected = async (scopeId: string, sessionId: string, adapterId: string): Promise<void> => {
    const parsed = parseSlug(scopeId);
    if (!parsed.ok) throw new Error(parsed.reason);
    const store = await (await openStores()).get(parsed.slug);
    await writeAudit(store, {
      kind: 'adapter_selected',
      actor: 'system',
      receptionistId: store.receptionistId,
      sessionId,
      adapterId,
    });
  };

  const access: HomeAccess = {
    home,
    receptionist,
    receptionists: async () => (await openRegistry()).listReceptionists(),

    storeOf: async (slug) => (await openStores()).get(slug),

    async scopeFor(scopeId: string, adapter: AdapterDescriptor<string>): Promise<Scope> {
      const row = await receptionist(scopeId);
      if (row === undefined) throw new Error(`no receptionist ${scopeId}; check cardea receptionist list`);
      // A receptionist that is being removed gets no new adapter: what it has lets its calls end.
      if (row.state === 'removing') throw new Error(`${row.slug} is being removed`);
      // Storage is the adapter's own key prefix in this receptionist's own file, and nothing else.
      let storage: ScopeStorage | undefined;
      if (adapter.needsStorage === true) {
        const store = await (await openStores()).get(row.slug);
        if (!(await hasAdapterStorage(store))) {
          throw new Error(
            `${adapter.id} needs adapter storage, which the file of ${row.slug} does not have yet (its table comes with the settings migration)`,
          );
        }
        storage = createSqliteScopeStorage(store, adapter.id);
      }
      const scope = createScope({
        id: row.slug,
        displayName: spokenName(row.brand),
        dir: scopeDir(home, row.slug, adapter.id),
        secrets: secretsFor(row.slug, adapter),
        ...(storage === undefined ? {} : { storage }),
      });
      // createScope seals the storage in a copy; link it so the built-in memory reaches its file.
      if (storage !== undefined && scope.storage !== undefined) linkScopeStorage(scope.storage, storage);
      return scope;
    },

    secretsFor,

    doctorTarget: (row, adapter) => ({
      receptionist: row.slug,
      displayName: spokenName(row.brand),
      adapter,
      dir: scopeDir(home, row.slug, adapter.id),
      backend,
      env: (name) => env[name],
    }),

    onSelect(scopeId, _capability, sessionId, adapterId) {
      const write = selected(scopeId, sessionId, adapterId).catch((error: unknown) => {
        // The row is refused when the session id is not an id; the selection itself still stands.
        logger?.warn({ err: error, adapterId }, 'adapter_selected audit row was not written');
      });
      pending.add(write);
      void write.finally(() => pending.delete(write));
    },

    async settled(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
    },

    async release(slug: Slug): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
      if (stores !== undefined) await stores.then((s) => s.close(slug)).catch(() => undefined);
    },

    async close(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
      const openedStores = stores;
      const openedRegistry = registry;
      stores = undefined;
      registry = undefined;
      if (openedStores !== undefined) await openedStores.then((s) => s.closeAll()).catch(() => undefined);
      if (openedRegistry !== undefined) await openedRegistry.then((s) => s.close()).catch(() => undefined);
    },
  };
  return Object.freeze(access);
}

/** One open home with its resolver; `close` drains the resolver, then closes the home's files. */
export interface HomeRuntime {
  readonly access: HomeAccess;
  readonly resolver: Resolver;
  memory(slug: string): MemoryCapability;
  /** What each receptionist of this home has configured: its stored settings, where the build reads them. */
  readonly choose: ChooseAdapter;
  /**
   * The speech voice of one call (PANT-3386): with `assistant`, the voice of the assistant a mixed role picked
   * for this call when it is not the role's default; otherwise the receptionist's own `tts`.
   */
  speech(slug: string, assistant?: string): Promise<ResolveResult>;
  /** Disposes one receptionist's adapters and closes its file; no other receptionist is touched (D10). */
  release(slug: Slug): Promise<void>;
  close(): Promise<void>;
}

export interface AdapterCoreOptions {
  registry: Registry;
  choose: ChooseAdapter;
  /** Opens a home with its resolver; supplied by the composition root. */
  open(home: HomePath): HomeRuntime;
}

async function chosen(choose: ChooseAdapter, scopeId: string, capability: string): Promise<ResolverChoice | null> {
  try {
    return await choose(scopeId, capability);
  } catch {
    return null;
  }
}

/** Check configured adapters, including Circleback and active booking providers. Local model warm-up is opt-in. */
export async function homeAdapterFindings(
  core: AdapterCoreOptions,
  home: HomePath,
  probeModel = false,
): Promise<AdapterFinding[]> {
  const runtime = core.open(home);
  try {
    const targets: AdapterDoctorTarget[] = [];
    const findings: AdapterFinding[] = [];
    for (const row of await runtime.access.receptionists()) {
      for (const capability of core.registry.capabilities) {
        const choice = await chosen(runtime.choose, row.slug, capability);
        if (choice === null) continue;
        const adapter = core.registry.get(choice.adapterId);
        if (adapter === undefined || adapter.capability !== capability) {
          findings.push({
            receptionist: row.slug,
            adapter: choice.adapterId,
            level: 'warn',
            message: `${capability}: the configured adapter ${choice.adapterId} is not in this version`,
            fix: 'Run cardea adapters list and choose a listed adapter.',
          });
          continue;
        }
        try {
          const target = runtime.access.doctorTarget(row, adapter);
          targets.push(target);
          // Keep generic adapter checks offline and the DoctorContext presence-only.
          if (probeModel && capability === 'llm') {
            const source = { receptionist: row.slug, adapter: adapter.id };
            try {
              const model = await runtime.resolver.get(row.slug, capability);
              const warm = model.ok ? (model.instance as LlmAdapter).warm : undefined;
              if (warm) {
                await warm(AbortSignal.timeout(30_000));
                findings.push({ ...source, level: 'ok', message: 'Local model answered.' });
              } else {
                findings.push({
                  ...source,
                  level: 'fail',
                  message: 'No local model probe available.',
                  fix: 'Configure a loopback model or omit --probe-model for hosted models.',
                });
              }
            } catch {
              findings.push({
                ...source,
                level: 'fail',
                message: 'Local model did not answer.',
                fix: 'Check the model server and model name, then retry cardea doctor --probe-model.',
              });
            }
          }
          if (adapter.id === LIVEKIT_RUNTIME_ID) {
            // What hears the audio, and whether a speech server of your own answers (PANT-3460).
            const secrets = runtime.access.secretsFor(row.slug, adapter);
            for (const finding of await speechFindings({
              scopeId: row.slug,
              settings: choice.settings,
              hasSecret: async (name) => (await secrets.get(name)) !== undefined,
            }))
              findings.push({ receptionist: row.slug, adapter: adapter.id, ...finding });
          }
          if (adapter === circleback) {
            const key = await runtime.access.secretsFor(row.slug, adapter).get('API_KEY');
            if (key) findings.push({ receptionist: row.slug, adapter: adapter.id, ...(await checkCircleback(key)) });
          }
          if (capability === BOOKING_CAPABILITY) {
            const stored = await receptionistSettings(home, row.slug);
            if (stored.ok) {
              const fail = (message: string, fix?: string) =>
                findings.push({
                  receptionist: row.slug,
                  adapter: adapter.id,
                  level: 'fail',
                  message,
                  fix: fix ?? 'Check the booking account and run cardea settings wizard ' + row.slug + ' booking.',
                });
              const saved = bookingOf(stored.settings.document);
              if (saved.mode !== 'off') {
                let provider: BookingAdapter | undefined;
                try {
                  const resolved = await runtime.resolver.get(row.slug, capability);
                  if (resolved.ok) provider = resolved.instance as BookingAdapter;
                } catch {
                  provider = undefined;
                }
                // A provider with a single meeting type offers it when none is chosen (PANT-3418).
                const cfg = withDefaultEventType(saved, provider);
                if (!cfg.event_type)
                  fail(
                    `${NO_EVENT_TYPE} Calls that ask for an appointment get a message taken instead.`,
                    `Choose one: run cardea settings wizard ${row.slug} booking, or cardea settings set ${row.slug} booking.event_type <id>.`,
                  );
                else if (provider === undefined)
                  fail('Booking provider could not list free times. Calls cannot offer appointments.');
                else
                  try {
                    const now = Date.now();
                    await provider.slots(
                      {
                        eventTypeId: cfg.event_type,
                        from: new Date(now + 60000).toISOString(),
                        to: new Date(now + 86400000).toISOString(),
                        timeZone: cfg.time_zone,
                      },
                      AbortSignal.timeout(10000),
                    );
                  } catch {
                    fail('Booking provider could not list free times. Calls cannot offer appointments.');
                  }
              }
            }
          }
          if (capability === 'calendar') {
            // Offline calendar checks (J3.26, J3.131): address well-formed and invite_address set when select is attendee.
            if (adapter.id === CALENDAR_ICS_FEED_ID) {
              const scopedSecrets = adapterSecrets({
                scopeId: row.slug,
                adapterId: adapter.id,
                specs: adapter.secrets,
                backend: target.backend,
              });
              const rawSecret = (await scopedSecrets.get(ICS_FEED_SECRET_NAME))?.reveal();
              if (rawSecret) {
                try {
                  parseFeedUrl(rawSecret, {
                    allowPrivate: Boolean((choice.settings as Record<string, unknown> | undefined)?.allowPrivate),
                  });
                } catch (err) {
                  const reason = err instanceof CalendarReadError ? err.reason : 'insecure_url';
                  findings.push({
                    receptionist: row.slug,
                    adapter: adapter.id,
                    level: 'fail',
                    message: `${adapter.id}: stored feed address is not well formed (${reason}).`,
                    fix: `Run cardea settings wizard ${row.slug} calendar to enter a valid https feed address.`,
                  });
                }
              }
            }
            if (adapter.id === CALENDAR_CALCOM_ID) {
              const settings = CalcomSettingsSchema.safeParse(choice.settings);
              const reason = settings.success ? calcomAddressProblem(settings.data) : 'insecure_url';
              if (reason !== undefined) {
                findings.push({
                  receptionist: row.slug,
                  adapter: adapter.id,
                  level: 'fail',
                  message: `${adapter.id}: the stored base address cannot be used (${reason}).`,
                  fix: `Run cardea settings wizard ${row.slug} calendar to enter a valid https base address.`,
                });
              }
            }
            if (adapter.id === CALENDAR_CALDAV_ID) {
              const settings = CaldavSettingsSchema.safeParse(choice.settings);
              const reason = settings.success ? caldavAddressProblem(settings.data) : 'insecure_url';
              if (reason !== undefined) {
                findings.push({
                  receptionist: row.slug,
                  adapter: adapter.id,
                  level: 'fail',
                  message: `${adapter.id}: the stored server address cannot be used (${reason}).`,
                  fix: `Run cardea settings wizard ${row.slug} calendar to enter a valid https server address.`,
                });
              }
            }
            try {
              const stored = await receptionistSettings(home, row.slug);
              if (stored.ok) {
                const meetings = meetingsOf(stored.settings.document);
                // A receptionist that joins no meetings needs no invite address (PANT-3161).
                if (meetings.auto_join !== 'off' && meetings.select === 'attendee' && !meetings.invite_address) {
                  findings.push({
                    receptionist: row.slug,
                    adapter: adapter.id,
                    level: 'fail',
                    message: `${adapter.id}: meetings.select is 'attendee' but meetings.invite_address is not set.`,
                    fix: `Run cardea settings wizard ${row.slug} calendar, or cardea settings set ${row.slug} meetings.invite_address <address> (or set meetings.select every_event).`,
                  });
                }
              }
            } catch {
              // Settings file check is handled elsewhere; never throw from doctor.
            }
          }
        } catch (error) {
          findings.push({
            receptionist: row.slug,
            adapter: adapter.id,
            level: 'warn',
            message: `${adapter.id}: the adapter directory cannot be used: ${text(error)}`,
          });
        }
      }
    }
    findings.push(...(await browserVoiceSpeech(core, runtime, home)));
    return [...findings, ...(await allAdapterFindings(targets))];
  } finally {
    await runtime.close();
  }
}

/**
 * The speech checks of a browser voice kept in `response_rules.local_voice` while the voice runtime choice is
 * another adapter (PANT-3460): what hears the audio, and whether a speech server of your own answers.
 */
async function browserVoiceSpeech(
  core: AdapterCoreOptions,
  runtime: ReturnType<AdapterCoreOptions['open']>,
  home: HomePath,
): Promise<AdapterFinding[]> {
  const adapter = core.registry.get(LIVEKIT_RUNTIME_ID);
  if (adapter === undefined) return [];
  const findings: AdapterFinding[] = [];
  for (const row of await runtime.access.receptionists()) {
    try {
      if ((await chosen(runtime.choose, row.slug, adapter.capability))?.adapterId === adapter.id) continue;
      const stored = await receptionistSettings(home, row.slug);
      if (!stored.ok) continue;
      const block = stored.settings.document.response_rules?.local_voice as Record<string, unknown> | undefined;
      if (block?.version !== 1 || block.enabled !== true || block.adapter !== adapter.id) continue;
      const secrets = runtime.access.secretsFor(row.slug, adapter);
      for (const finding of await speechFindings({
        scopeId: row.slug,
        settings: block.settings,
        hasSecret: async (name) => (await secrets.get(name)) !== undefined,
      }))
        findings.push({ receptionist: row.slug, adapter: adapter.id, ...finding });
    } catch {
      // A receptionist whose settings cannot be read is reported by the settings checks; never throw from doctor.
    }
  }
  return findings;
}

/** A settings field's JSON type, or "value" when the schema has no plain JSON form. */
function fieldType(field: unknown): string {
  try {
    const json = z.toJSONSchema(field as z.ZodType, { io: 'input', unrepresentable: 'any' }) as {
      type?: unknown;
      enum?: unknown;
    };
    if (Array.isArray(json.enum)) return json.enum.map(String).join(' | ');
    return typeof json.type === 'string' ? json.type : 'value';
  } catch {
    return 'value';
  }
}

function details(adapter: AdapterDescriptor<string>): AdapterDetails {
  const shape = adapter.settingsSchema.shape as Record<string, z.ZodType>;
  return {
    adapter: adapter.id,
    capability: adapter.capability,
    title: adapter.title,
    summary: adapter.summary,
    firstParty: adapter.firstParty,
    settingsVersion: adapter.settingsVersion,
    settings: Object.entries(shape).map(([field, schema]) => ({
      field,
      type: fieldType(schema),
      required: !schema.safeParse(undefined).success,
    })),
    declared: adapter.secrets.map((spec) => ({
      name: spec.name,
      purpose: spec.purpose,
      required: spec.required,
      receptionistOnly: spec.receptionistOnly === true,
    })),
    wizardSteps: adapter.wizardSteps.map((step) => ({
      step: step.id,
      title: step.title,
      fields: step.fields.map((field) => field.name),
    })),
  };
}

/**
 * Sets, reads back and deletes the probe name through the receptionist's own secrets handle. A value
 * the receptionist had in `secrets.env` is put back; an install default is never touched.
 */
async function probeRoundTrip(secrets: ScopedSecrets, usedInstallDefault: () => boolean): Promise<boolean> {
  const before = await secrets.get(PROBE_SECRET);
  const own = before !== undefined && !usedInstallDefault();
  const value = `probe-${randomUUID()}`;
  let readBack = false;
  await secrets.set(PROBE_SECRET, Secret.of(value));
  try {
    readBack = (await secrets.get(PROBE_SECRET))?.reveal() === value;
  } finally {
    await secrets.delete(PROBE_SECRET);
  }
  // Only a value that was in secrets.env was overwritten; one from the environment still stands.
  if (own && readBack && before !== undefined) await secrets.set(PROBE_SECRET, before);
  return readBack;
}

/**
 * True when `home` holds a value for one adapter field of one receptionist, its own or the install
 * default. Only presence leaves this function, never the value (ui-wizard-settings).
 */
export async function secretHeld(
  home: HomePath,
  env: Env,
  key: { slug: string; adapterId: string; name: string },
): Promise<boolean> {
  const backend = openSecretBackend({ home, env });
  if ((await backend.read(secretKey(key.slug, key.adapterId, key.name))) !== undefined) return true;
  return (await backend.read(secretKey(INSTALL_SCOPE, key.adapterId, key.name))) !== undefined;
}

/** The rows of the planned adapters of one capability: state `planned`, never a command that chooses them. */
function plannedRows(capability: string): AdapterListEntry[] {
  return plannedFor(capability).map((entry) => ({
    capability,
    adapter: entry.id,
    title: entry.label,
    state: 'planned',
    choose: null,
    planned: { ticket: entry.ticket, about: entry.about },
  }));
}

/** The functions behind the `adapters` operations. */
export function createAdapterServices(core: AdapterCoreOptions): AdapterServices {
  const { registry, choose } = core;

  return {
    async listAdapters() {
      const adapters: AdapterListEntry[] = [];
      for (const capability of registry.capabilities) {
        const registered = registry.byCapability(capability);
        const choice = await chosen(choose, INSTALL_SCOPE, capability);
        const active = registered.find((adapter) => adapter.id === choice?.adapterId)?.id;
        if (registered.length === 0)
          adapters.push({ capability, adapter: null, title: null, state: 'unavailable', choose: null });
        for (const adapter of registered) {
          const choose = adapter.id === active ? null : chooseAdapterCommand(adapter);
          adapters.push({
            capability,
            adapter: adapter.id,
            title: adapter.title,
            state:
              adapter.id === active
                ? 'active'
                : active !== undefined
                  ? 'alternative'
                  : choose === null
                    ? 'unavailable'
                    : 'choosable',
            choose,
          });
        }
        // The planned adapters follow the built ones of their capability, greyed and never chosen (PANT-3021).
        adapters.push(...plannedRows(capability));
      }
      // A capability only planned so far (the server providers) comes after the application's own.
      const onlyPlanned = plannedCapabilities().filter((capability) => !registry.capabilities.includes(capability));
      for (const capability of onlyPlanned) adapters.push(...plannedRows(capability));
      return { capabilities: [...registry.capabilities, ...onlyPlanned], adapters };
    },

    async showAdapter(_home, adapterId) {
      const adapter = registry.get(adapterId);
      return adapter === undefined ? undefined : details(adapter);
    },

    async checkAdapter(home, { slug, capability }): Promise<AdapterCheckResult> {
      if (!registry.capabilities.includes(capability)) {
        return {
          ok: false,
          reason: `${JSON.stringify(capability)} is not a capability; choose one of: ${registry.capabilities.join(', ')}`,
        };
      }
      const runtime = core.open(home);
      try {
        let row: ReceptionistRow | undefined;
        try {
          row = await runtime.access.receptionist(slug);
        } catch (error) {
          return { ok: false, reason: text(error) };
        }
        if (row === undefined) return { ok: false, reason: `no receptionist ${slug}; check cardea receptionist list` };
        const receptionist: Slug = row.slug;

        const choice = await chosen(runtime.choose, receptionist, capability);
        if (choice === null) {
          const none = { ok: true, receptionist, capability, adapter: null, probe: 'skipped' } as const;
          if (registry.byCapability(capability).length === 0) return { ...none, noneInBuild: true, findings: [] };
          const choose = chooseCapabilityCommand(capability, receptionist);
          const findings: AdapterCheckFinding[] =
            choose === null
              ? []
              : [{ level: 'note', message: `${receptionist} has no ${capability} adapter`, fix: `Run ${choose}` }];
          return { ...none, findings };
        }
        const adapter = registry.get(choice.adapterId);
        if (adapter === undefined || adapter.capability !== capability) {
          return {
            ok: true,
            receptionist,
            capability,
            adapter: null,
            probe: 'skipped',
            findings: [
              {
                level: 'fail',
                message: `${capability}: the configured adapter ${choice.adapterId} is not in this version`,
                fix: 'Run cardea adapters list and choose a listed adapter.',
              },
            ],
          };
        }

        // Resolve: the adapter starts for this receptionist exactly as it would for a call.
        const resolved = await runtime.resolver.get(receptionist, capability);
        let target: AdapterDoctorTarget;
        try {
          target = runtime.access.doctorTarget(row, adapter);
        } catch (error) {
          const message = resolved.ok
            ? `${adapter.id}: the adapter directory cannot be used: ${text(error)}`
            : resolved.reason;
          return {
            ok: true,
            receptionist,
            capability,
            adapter: adapter.id,
            probe: 'skipped',
            findings: [{ level: 'fail', message }],
          };
        }
        const inspection = await inspectAdapter(target);
        const findings: AdapterCheckFinding[] = inspection.findings.map(({ level, message, fix }) => ({
          level,
          message,
          ...(fix === undefined ? {} : { fix }),
        }));
        if (adapter.id === LIVEKIT_RUNTIME_ID) {
          // The speech checks need the stored settings, which the descriptor's doctor never gets (PANT-3460).
          const secrets = runtime.access.secretsFor(receptionist, adapter);
          for (const { level, message, fix } of await speechFindings({
            scopeId: receptionist,
            settings: choice.settings,
            hasSecret: async (name) => (await secrets.get(name)) !== undefined,
          }))
            findings.push({ level, message, ...(fix === undefined ? {} : { fix }) });
        }
        if (!resolved.ok) {
          findings.unshift({ level: 'fail', message: inspection.scrub(resolved.reason) });
          return { ok: true, receptionist, capability, adapter: adapter.id, probe: 'skipped', findings };
        }

        let probe: 'ok' | 'failed' | 'skipped' = 'skipped';
        if (capability === 'memory' && !findings.some((f) => f.level === 'fail')) {
          try {
            // A read-scoped check must never publish a test entry into a live public index.
            const scope = await runtime.access.scopeFor(receptionist, adapter);
            if (resolved.adapterId !== adapter.id || !adapter.needsStorage) throw new Error('No isolated probe');
            await memorySelfTest(adapter, scope, choice.settings);
            probe = 'ok';
            findings.push({ level: 'ok', message: `${adapter.id}: doctor ok, put/get/public self-test ok` });
          } catch {
            probe = 'failed';
            findings.push({
              level: 'fail',
              message: `${adapter.id}: isolated put/get/public self-test failed`,
              fix: 'Check the memory adapter settings and storage.',
            });
          }
        }
        if (adapter.secrets.some((spec) => spec.name === PROBE_SECRET)) {
          let usedInstallDefault = false;
          const secrets = runtime.access.secretsFor(receptionist, adapter, () => {
            usedInstallDefault = true;
          });
          try {
            const readBack = await probeRoundTrip(secrets, () => usedInstallDefault);
            probe = readBack ? 'ok' : 'failed';
            findings.push(
              readBack
                ? { level: 'ok', message: `${adapter.id}: ${PROBE_SECRET} was set, read back and deleted` }
                : {
                    level: 'fail',
                    message: `${adapter.id}: the value written to ${PROBE_SECRET} was not the value read back`,
                    fix: `A ${PROBE_SECRET} value in the environment or a _FILE variable hides secrets.env; unset it and run the check again.`,
                  },
            );
          } catch (error) {
            probe = 'failed';
            findings.push({
              level: 'fail',
              message: inspection.scrub(`${adapter.id}: the ${PROBE_SECRET} round trip failed: ${text(error)}`),
            });
          }
        }
        return { ok: true, receptionist, capability, adapter: adapter.id, probe, findings };
      } finally {
        await runtime.close();
      }
    },
  };
}
