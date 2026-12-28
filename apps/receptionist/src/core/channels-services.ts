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
import type { AdapterDescriptor, DoctorFinding, Registry } from '@cardea/conversation';
import { GMAIL, GMAIL_CLIENT_ID, GMAIL_GRANT, grantGmail } from '../adapters/channel/gmail/settings.js';
import { channelKindOf } from '../channels/kind.js';
import type { HomePath } from '../home/resolve.js';
import type {
  ChangeBy,
  ChannelChangeResult,
  ChannelRow,
  ChannelSettings,
  ChannelsListResult,
  ChannelsServices,
  ReceptionistStatus,
  TerminalSecretField,
} from '../operations/types.js';
import { ACCOUNT_LABEL, bookingOf, connectionKey } from '../settings/schema.js';
import { receptionistSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import {
  deleteSecrets,
  missingSecrets,
  refusedSecrets,
  storedWith,
  terminalHelp,
  terminalSecretFields,
} from './adapter-secrets.js';
import type { HomeRuntime } from './adapters.js';
import type { ConnectedChannels } from './connected-channels.js';
import { accountDescriptor, accountTyped } from './connection-secrets.js';
import { isInitialised } from './init.js';
import { receptionistStatus } from './status.js';

// A configured channel can be down, serving guests, or missing its notice destination.
// Only the running service can report that an operator channel actually has notify.
export async function bookingNoticeFindings(
  home: HomePath,
  rows: readonly { slug: string; channels?: ReceptionistStatus['channels'] }[],
): Promise<DoctorFinding[]> {
  if (!isInitialised(home)) return [];
  const findings: DoctorFinding[] = [];
  for (const { slug, state } of await receptionistStatus(home)) {
    if (
      state !== 'ready' ||
      rows.find((row) => row.slug === slug)?.channels?.some((c) => c.state === 'running' && c.notify)
    )
      continue;
    const stored = await receptionistSettings(home, slug as Slug);
    if (!stored.ok) continue;
    const booking = bookingOf(stored.settings.document);
    if (booking.mode === 'off' || !booking.event_type) continue;
    findings.push({
      level: 'warn',
      message: `${slug}: held bookings will wait unseen because no operator channel is running with notices.`,
      fix: `Check cardea booking list ${slug} and connect an operator_only channel with a notice destination.`,
    });
  }
  return findings;
}

export interface ChannelsServicesDeps {
  registry: Registry;
  /** Offline consent seam used by the channel tests. */
  gmailGrant?: typeof grantGmail;
  settings: ChannelSettings;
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
  return terminalSecretFields(messageAdapter(registry, adapterId)).filter(
    (field) => adapterId !== GMAIL || field.name !== GMAIL_GRANT,
  );
}

export function createChannelsServices(deps: ChannelsServicesDeps): ChannelsServices {
  const { registry } = deps;

  const changed = (
    result: Awaited<ReturnType<ChannelSettings['setChannel']>>,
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
    connectHelp: (adapter) => terminalHelp(messageAdapter(registry, adapter)),

    async list(home, slug): Promise<ChannelsListResult> {
      const stored = await receptionistSettings(home, slug);
      if (!stored.ok) return stored;
      const running = deps.running?.(home, slug);
      const views = new Map((running?.list() ?? []).map((view) => [view.id, view]));
      const labels: Record<string, string> = {};
      const channels: ChannelRow[] = (stored.settings.document.channels ?? []).map((entry) => {
        const key = connectionKey(entry);
        const view = views.get(key);
        const adapter = registry.get(entry.id);
        const label = (running?.instance(key) as Labelled | undefined)?.label?.();
        if (typeof label === 'string' && label !== '') labels[key] = label.slice(0, LABEL_MAX);
        return {
          adapter: entry.id,
          ...(entry.account === undefined ? {} : { account: entry.account }),
          kind: adapter === undefined ? 'message' : channelKindOf(adapter),
          audience: entry.audience,
          state: view?.state ?? 'not_started',
          ...(view?.reason === undefined ? {} : { reason: view.reason }),
          sessions_today: view?.sessionsToday ?? 0,
        };
      });
      return { ok: true, receptionist: slug, channels, labels };
    },

    async connect(
      home,
      { slug, adapter, account, settings: asked, secrets },
      by: ChangeBy,
    ): Promise<ChannelChangeResult> {
      const descriptor = messageAdapter(registry, adapter);
      if (descriptor === undefined) {
        return { ok: false, reason: 'that is not a text channel adapter; run cardea adapters list' };
      }
      if (account !== undefined && !ACCOUNT_LABEL.test(account)) {
        return { ok: false, reason: 'an account label is lower case letters and digits, like work; nothing changed.' };
      }
      // The values are typed at the terminal by a person; nothing else may connect a channel.
      if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) {
        return {
          ok: false,
          reason: 'connecting a channel needs a person to confirm it in an interactive terminal; nothing changed.',
        };
      }
      // One that is already connected keeps the token it runs with: the change is refused as it is.
      const current = await receptionistSettings(home, slug);
      const key = connectionKey({ id: adapter, account });
      const held =
        current.ok && (current.settings.document.channels ?? []).some((entry) => connectionKey(entry) === key);
      let settings = asked;
      const typed = new Map(secrets);
      // Approved in the browser (PANT-3413): Google's answer came back to the operator listener, which already
      // traded it for the grant, and the client id typed in the page becomes the connection's setting.
      const typedClientId = typed.get(GMAIL_CLIENT_ID);
      typed.delete(GMAIL_CLIENT_ID);
      if (typedClientId !== undefined) {
        if (adapter !== GMAIL || typeof settings.client_id === 'string') {
          return { ok: false, reason: 'that change already names its client id; nothing changed.' };
        }
        settings = { ...settings, client_id: typedClientId.reveal() };
      }
      if (adapter === GMAIL && !held && !typed.has(GMAIL_GRANT)) {
        try {
          typed.set(
            GMAIL_GRANT,
            await (deps.gmailGrant ?? grantGmail)(settings, secrets, (address) =>
              process.stderr.write(`Open on this machine to grant Gmail access: ${address}\n`),
            ),
          );
        } catch {
          return {
            ok: false,
            reason: 'Gmail setup failed. Check the client, mail settings and both permissions. Nothing changed.',
          };
        }
      }
      const refused = missingSecrets(descriptor, typed) ?? refusedSecrets(descriptor, settings, typed);
      if (refused !== undefined) return { ok: false, reason: refused };
      const change = () =>
        deps.settings.setChannel(home, { slug, adapter, account, change: { kind: 'connect', settings } }, by);
      // Another account keeps its values under its own names (PANT-2937): never the default's.
      const result = held
        ? await change()
        : await storedWith(
            deps.open,
            home,
            { slug, adapter: accountDescriptor(descriptor, account), typed: accountTyped(typed, account) },
            change,
          );
      await deps.running?.(home, slug)?.sync();
      return changed(result, adapter, [`${key} connected to ${slug} for the operator only.`]);
    },

    async audience(home, { slug, adapter, account, audience }, by): Promise<ChannelChangeResult> {
      const result = await deps.settings.setChannel(
        home,
        { slug, adapter, account, change: { kind: 'audience', audience } },
        by,
      );
      // The running channel reads its audience live: the next message is answered under the new one.
      await deps.running?.(home, slug)?.sync();
      return changed(result, adapter, [
        `${connectionKey({ id: adapter, account })} on ${slug} now serves ${audience === 'guests' ? 'guests' : 'the operator only'}.`,
      ]);
    },

    async disconnect(home, { slug, adapter, account }, by): Promise<ChannelChangeResult> {
      const key = connectionKey({ id: adapter, account });
      if (by.confirmedVia === undefined && by.typedConfirmation !== true) {
        return {
          ok: false,
          reason: `disconnecting ${key} needs a confirmation from a person or --yes; nothing changed.`,
        };
      }
      const running = deps.running?.(home, slug);
      // Finish first: the channel's open sessions end and are recorded before anything is removed.
      await running?.stop(key);
      const result = await deps.settings.setChannel(
        home,
        { slug, adapter, account, change: { kind: 'disconnect' } },
        by,
      );
      if (!result.ok || !result.changed) return changed(result, adapter, []);
      const descriptor = registry.get(adapter);
      // Only this connection's own secrets go; another account of the adapter keeps its own.
      if (descriptor !== undefined) await deleteSecrets(deps.open, home, slug, accountDescriptor(descriptor, account));
      const after = await receptionistSettings(home, slug);
      const stillUsed = after.ok && (after.settings.document.channels ?? []).some((entry) => entry.id === adapter);
      if (!stillUsed) {
        const system = await openSystemStore(home);
        try {
          const row = await system.getReceptionist(slug);
          if (row !== undefined) await system.deleteRouteBinding(row.id, adapter);
        } finally {
          await system.close();
        }
      }
      await running?.sync();
      return changed(result, adapter, [`${key} disconnected from ${slug}; its secrets and route are removed.`]);
    },
  };
}
