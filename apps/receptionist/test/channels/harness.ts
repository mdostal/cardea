// A home for the channels operation tests: the receptionist `studio`, a registry that also holds the
// test-only text channels of `support.ts`, its running connected channels on a fake conversation host,
// the `channels` services over them, and the CLI, the operator API and MCP over the real operations
// with terminal approvals. Nothing reaches a network; the token typed at the "terminal" is invented.
import { Secret } from '@cardea/conversation';
import type { ConversationHost } from '../../src/contracts/channel.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createChannelsServices } from '../../src/core/channels-services.js';
import { createConnectedChannels } from '../../src/core/connected-channels.js';
import { createContactLinksServices } from '../../src/core/contact-links.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices, TerminalSecretField } from '../../src/operations/types.js';
import { textLimitsOf } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';
import { newProbe, type TextChannelOptions, type TextChannelProbe, textChannel } from './support.js';

/** An invented token, typed at the test terminal. */
export const TYPED_TOKEN = 'test-bot-token-0000';

export const CHAT = 'channel.test-chat';
export const OTHER = 'channel.test-other';

/** A host that records each session begun and never calls a model. */
export function fakeHost(): ConversationHost & { begun: string[] } {
  const begun: string[] = [];
  return {
    begun,
    async begin(init) {
      begun.push(init.channelSessionRef);
      return {} as never;
    },
  };
}

export async function channelsHome(
  channels: readonly { id: `channel.${string}`; opts?: TextChannelOptions }[] = [{ id: CHAT }, { id: OTHER }],
) {
  const probes = new Map<string, TextChannelProbe>();
  const adapters = channels.map(({ id, opts }) => {
    const probe = newProbe();
    probes.set(id, probe);
    return textChannel(id, probe, opts);
  });
  let services: Partial<OperationServices> = {};
  /** The fake host each channel's latest start was given. */
  const hosts = new Map<string, ReturnType<typeof fakeHost>>();
  const h = await settingsHome({ adapters, services: () => services });
  const runtime = h.mechanism.open(h.home);
  const connected = createConnectedChannels({
    slug: 'studio',
    registry: h.mechanism.registry,
    async read() {
      const stored = await receptionistSettings(h.home, slug('studio'));
      if (!stored.ok) throw new Error(stored.reason);
      return { channels: stored.settings.document.channels ?? [], text: textLimitsOf(stored.settings.document) };
    },
    scopeFor: (adapter) => runtime.access.scopeFor('studio', adapter),
    host: async (entry) => {
      const host = fakeHost();
      hosts.set(entry.id, host);
      return { host, close: async () => {} };
    },
    salt: async () => 'salt-channels-harness-0001',
    stopWaitMs: 1_000,
  });
  services = {
    contactLinks: createContactLinksServices({ registry: h.mechanism.registry }),
    channels: createChannelsServices({
      registry: h.mechanism.registry,
      settings: h.service,
      open: (home) => h.mechanism.open(home),
      running: (_home, name) => (name === 'studio' ? connected : undefined),
    }),
  };
  const allServices = (): OperationServices => ({ ...h.service, ...services }) as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: allServices() });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services: allServices(), approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home: h.home, services: allServices(), approvals }, { scope: 'full' });

  /** The person at the terminal: confirms, and types the invented token for each secret field. */
  const asked: TerminalSecretField[] = [];
  const person = {
    isTerminal: true,
    confirm: async () => true,
    ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
    askSecret: async (field: TerminalSecretField) => {
      asked.push(field);
      return Secret.of(TYPED_TOKEN);
    },
  };

  return {
    ...h,
    probes,
    hosts,
    connected,
    approvals,
    app,
    mcp,
    person,
    asked,
    services: allServices,
    api: (operation: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload }),
    /** The stored secret of `adapter` under studio, revealed. */
    async secret(adapter: string, name = 'BOT_TOKEN') {
      const descriptor = h.mechanism.registry.get(adapter);
      if (descriptor === undefined) return undefined;
      return (await (await runtime.access.scopeFor('studio', descriptor)).secrets.get(name))?.reveal();
    },
    channelsDoc: async () =>
      ((await h.stored('studio')).document as { channels?: { id: string; audience: string }[] }).channels,
    async close() {
      await connected.close();
      await mcp.close();
      await app.close();
      await runtime.close();
    },
  };
}
