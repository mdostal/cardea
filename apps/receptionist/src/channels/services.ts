// The functions behind the `channels` operations (channels plan 4.2, 4.9): list, connect, change the
// audience of, and disconnect one receptionist's text channels. The settings half of each change is
// `setChannel` in src/settings/service.ts, which holds the approval and confirmation rules; this
// module adds what lives outside the document: the adapter's secrets in the receptionist's
// namespace, its route binding, and the running channels of the service when this process runs it.
//
// Connecting stores the secrets first and the entry second, so a channel never starts without its
// token. Disconnecting stops the running channel first (its open sessions finish and are recorded),
// then removes the entry, its secrets and its route binding. A process that is not the running
// service (a CLI call while `cardea start` runs elsewhere) changes the settings only; the running
// service reads them again within seconds and starts or stops the channel itself.
import type { AdapterDescriptor, Registry, Secret } from '@cardea/conversation';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import type {
  ChangeBy,
  ChannelChangeResult,
  ChannelRow,
  ChannelsListResult,
  ChannelsServices,
  TerminalSecretField,
} from '../operations/types.js';
import { receptionistSettings, type SettingsService } from '../settings/service.js';
import { openSystemStore } from '../store/system-store.js';
import type { ConnectedChannels } from './connected.js';
import { channelKindOf } from './kind.js';

export interface ChannelsServicesDeps {
  registry: Registry;
  settings: Pick<SettingsService, 'setChannel'>;
  /** Opens a home for its secrets; the caller's mechanism. */
  open(home: HomePath): HomeRuntime;
  /** The running channels of `slug` in this process, when it is the running service. */
  running?(home: HomePath, slug: string): ConnectedChannels | undefined;
}

/** A channel's label as its adapter reports it: text from the platform, returned as untrusted. */
interface Labelled {
  label?(): string | undefined;
}

const LABEL_MAX = 200;

function messageAdapter(registry: Registry, id: string): AdapterDescriptor<string> | undefined {
  const adapter = registry.get(id);
  if (adapter === undefined || adapter.capability !== 'channel' || channelKindOf(adapter) !== 'message')
    return undefined;
  return adapter;
}

/** The secret fields of a text channel adapter, labelled from its wizard step where it names them. */
export function channelSecretFields(registry: Registry, adapterId: string): TerminalSecretField[] {
  const adapter = messageAdapter(registry, adapterId);
  if (adapter === undefined) return [];
  const labels = new Map<string, string>();
  for (const step of adapter.wizardSteps ?? []) {
    for (const field of step.fields) if (field.kind === 'secret') labels.set(field.name, field.label);
  }
  return (adapter.secrets ?? []).map((secret) => ({
    name: secret.name,
    label: labels.get(secret.name) ?? secret.name,
    required: secret.required,
  }));
}

export function createChannelsServices(deps: ChannelsServicesDeps): ChannelsServices {
  const { registry } = deps;

  const withHome = async <T>(home: HomePath, run: (opened: HomeRuntime) => Promise<T>): Promise<T> => {
    const opened = deps.open(home);
    try {
      return await run(opened);
    } finally {
      await opened.close();
    }
  };

  const changed = (
    result: Awaited<ReturnType<SettingsService['setChannel']>>,
    adapter: string,
    lines: string[],
  ): ChannelChangeResult =>
    result.ok
      ? {
          ok: true,
          receptionist: result.receptionist,
          adapter,
          changed: result.changed,
          revision: result.revision,
          lines: result.changed ? lines : [],
        }
      : result;

  return {
    secretFields: (adapter) => channelSecretFields(registry, adapter),

    async list(home, slug): Promise<ChannelsListResult> {
      const stored = await receptionistSettings(home, slug);
      if (!stored.ok) return stored;
      const running = deps.running?.(home, slug);
      const views = new Map((running?.list() ?? []).map((view) => [view.id, view]));
      const labels: Record<string, string> = {};
      const channels: ChannelRow[] = (stored.settings.document.channels ?? []).map((entry) => {
        const view = views.get(entry.id);
        const adapter = registry.get(entry.id);
        const label = (running?.instance(entry.id) as Labelled | undefined)?.label?.();
        if (typeof label === 'string' && label !== '') labels[entry.id] = label.slice(0, LABEL_MAX);
        return {
          adapter: entry.id,
          kind: adapter === undefined ? 'message' : channelKindOf(adapter),
          audience: entry.audience,
          state: view?.state ?? 'not_started',
          ...(view?.reason === undefined ? {} : { reason: view.reason }),
          sessions_today: view?.sessionsToday ?? 0,
        };
      });
      return { ok: true, receptionist: slug, channels, labels };
    },

    async connect(home, { slug, adapter, settings, secrets }, by: ChangeBy): Promise<ChannelChangeResult> {
      const descriptor = messageAdapter(registry, adapter);
      if (descriptor === undefined) {
        return { ok: false, reason: 'that is not a text channel adapter; run cardea adapters list' };
      }
      // The values are typed at the terminal by a person; nothing else may connect a channel.
      if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) {
        return {
          ok: false,
          reason: 'connecting a channel needs a person to confirm it in an interactive terminal; nothing changed.',
        };
      }
      const missing = channelSecretFields(registry, adapter).filter(
        (field) => field.required && secrets.get(field.name) === undefined,
      );
      if (missing.length > 0) {
        return {
          ok: false,
          reason: `${missing.map((field) => field.name).join(', ')} must be typed at the terminal; nothing changed.`,
        };
      }
      // The token first, then the entry: a running service that reads the entry finds its secret.
      const stored = await withHome(home, async (opened) => {
        const scoped = opened.access.secretsFor(slug, descriptor);
        const written: string[] = [];
        for (const [name, value] of secrets) {
          if (!(descriptor.secrets ?? []).some((secret) => secret.name === name)) continue;
          await scoped.set(name, value as Secret);
          written.push(name);
        }
        return written;
      });
      const result = await deps.settings.setChannel(home, { slug, adapter, change: { kind: 'connect', settings } }, by);
      if (!result.ok || !result.changed) {
        // Nothing connected: the secrets typed for it are not kept.
        await withHome(home, async (opened) => {
          const scoped = opened.access.secretsFor(slug, descriptor);
          for (const name of stored) await scoped.delete(name);
        });
      }
      await deps.running?.(home, slug)?.sync();
      return changed(result, adapter, [`${adapter} connected to ${slug} for the operator only.`]);
    },

    async audience(home, { slug, adapter, audience }, by): Promise<ChannelChangeResult> {
      const result = await deps.settings.setChannel(
        home,
        { slug, adapter, change: { kind: 'audience', audience } },
        by,
      );
      // The running channel reads its audience live: the next message is answered under the new one.
      await deps.running?.(home, slug)?.sync();
      return changed(result, adapter, [
        `${adapter} on ${slug} now serves ${audience === 'guests' ? 'guests' : 'the operator only'}.`,
      ]);
    },

    async disconnect(home, { slug, adapter }, by): Promise<ChannelChangeResult> {
      if (by.confirmedVia === undefined && by.typedConfirmation !== true) {
        return {
          ok: false,
          reason: `disconnecting ${adapter} needs a confirmation from a person or --yes; nothing changed.`,
        };
      }
      const running = deps.running?.(home, slug);
      // Finish first: the channel's open sessions end and are recorded before anything is removed.
      await running?.stop(adapter);
      const result = await deps.settings.setChannel(home, { slug, adapter, change: { kind: 'disconnect' } }, by);
      if (!result.ok || !result.changed) return changed(result, adapter, []);
      const descriptor = registry.get(adapter);
      await withHome(home, async (opened) => {
        if (descriptor !== undefined) {
          const scoped = opened.access.secretsFor(slug, descriptor);
          for (const secret of descriptor.secrets ?? []) await scoped.delete(secret.name);
        }
      });
      const system = await openSystemStore(home);
      try {
        const row = await system.getReceptionist(slug);
        if (row !== undefined) await system.deleteRouteBinding(row.id, adapter);
      } finally {
        await system.close();
      }
      await running?.sync();
      return changed(result, adapter, [`${adapter} disconnected from ${slug}; its secrets and route are removed.`]);
    },
  };
}
