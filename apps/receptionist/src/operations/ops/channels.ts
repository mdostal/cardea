// The channels operations (channels plan 4.2, 4.9): list, connect, audience and disconnect one
// receptionist's text channels, on the CLI, the operator API and MCP.
//
// - `channels.list` reads. A platform label (a workspace or bot name) is outside text and comes back
//   only under `untrusted`.
// - `channels.connect` is approval-required. Over the API and MCP it only creates a pending approval;
//   the channel's secrets are typed by the person who approves it, at the terminal (D41). No input
//   field carries a secret: a settings key that names one, or looks like one, is refused before any
//   approval is recorded.
// - `channels.audience` is approval-required when it widens to `guests` and confirmed when it narrows.
// - `channels.disconnect` is confirmed: the channel's open sessions finish first, then the entry,
//   its secrets and its route binding are removed.
import { z } from 'zod';
import { insideRoleRefusal, roleAudienceOf } from '../../assistants/audience.js';
import { accountLabel, connectionKey } from '../../channels/connection.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, ChannelsServices, Operation, OperationContext, OperationServices } from '../types.js';
import { slugField } from './fields.js';
import { byName, connectionName } from './plain-words.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

/** Who makes a change the registry let through only once its confirmation was given on this surface. */
const confirmedBy = (ctx: OperationContext): ChangeBy => ({ ...changedBy(ctx), typedConfirmation: true });

const channelsOf = (services: OperationServices): ChannelsServices => {
  if (services.channels === undefined) throw new OperationError('channels are not available in this build.');
  return services.channels;
};

/** The id of a channel adapter. */
export const channelAdapterField = z
  .string()
  .max(64)
  .regex(/^channel\.[a-z0-9][a-z0-9_-]*$/, 'a channel adapter id looks like channel.example; run cardea adapters list');

/**
 * A second account on the same adapter (PANT-2937), such as a second Gmail inbox: its label. Left out,
 * the operation is about the adapter's first (default) account.
 */
export const channelAccountField = accountLabel.describe(
  'the account label of another account on the same adapter, for example work; leave out for the first account',
);

/** A settings key that names a secret, or looks like it holds one, is never accepted in a payload. */
const SECRET_LIKE = /(token|secret|password|passwd|credential|api[_-]?key|private[_-]?key|signing)/i;
const SETTING_KEY = /^[a-z][a-z0-9_]{0,47}$/;

/** The settings of an adapter being added: small values only, and nothing that names a secret. */
export const adapterSettingsField = z
  .record(z.string(), z.union([z.string().max(256), z.number(), z.boolean()]))
  .superRefine((settings, ctx) => {
    const keys = Object.keys(settings);
    if (keys.length > 16) ctx.addIssue({ code: 'custom', message: 'at most 16 settings' });
    for (const key of keys) {
      if (!SETTING_KEY.test(key)) {
        ctx.addIssue({ code: 'custom', message: 'a setting name is lower case letters, digits and _' });
      } else if (SECRET_LIKE.test(key)) {
        ctx.addIssue({
          code: 'custom',
          message: `${key} looks like a secret; secrets are typed at the terminal when a person approves, never sent`,
        });
      }
    }
  });

const rowSchema = z.strictObject({
  adapter: z.string(),
  account: z.string().nullable(),
  kind: z.enum(['message', 'live']),
  audience: z.enum(['operator_only', 'guests']),
  state: z.enum(['running', 'connecting', 'failed', 'not_started']),
  reason: z.string().nullable(),
  sessions_today: z.number().int(),
  label: untrusted(z.string(), { source: 'party' }).nullable(),
});

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({ receptionist: z.string(), channels: z.array(rowSchema) });

/** Lists the text channels connected to one receptionist. */
export const channelsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'channels.list',
  description:
    "List the text channels connected to a receptionist: each one's adapter, kind, audience (operator_only or guests), state and how many sessions it began today. A platform label comes back under untrusted.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const result = await channelsOf(ctx.services).list(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    return {
      receptionist: result.receptionist,
      channels: result.channels.map((row) => ({
        adapter: row.adapter,
        account: row.account ?? null,
        kind: row.kind,
        audience: row.audience,
        state: row.state,
        reason: row.reason ?? null,
        sessions_today: row.sessions_today,
        label: result.labels[connectionKey({ id: row.adapter, account: row.account })] ?? null,
      })),
    };
  },
};

const changeOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  lines: z.array(z.string()),
  next: z.string(),
});

const changed = (result: Awaited<ReturnType<ChannelsServices['connect']>>) => {
  if (!result.ok) throw new OperationError(result.reason);
  const { receptionist, adapter, changed: didChange, revision, lines } = result;
  return { receptionist, adapter, changed: didChange, revision, lines, next: `cardea channels list ${receptionist}` };
};

const connectInput = z.strictObject({
  slug: slugField,
  adapter: channelAdapterField,
  account: channelAccountField.optional(),
  settings: adapterSettingsField.optional(),
});

const named = (adapter: string, account: string | undefined) => connectionName(connectionKey({ id: adapter, account }));

const connectText = ({ slug, adapter, account }: z.infer<typeof connectInput>): string =>
  `Connect ${named(adapter, account)} to ${slug}. It answers only you at first, and asks for its keys next.`;

/** Connects one text channel to one receptionist, for the operator only. */
export const channelsConnectOperation: Operation<typeof connectInput, typeof changeOutput> = {
  name: 'channels.connect',
  description:
    'Connect a text channel to a receptionist. It starts for the operator only. To link another account of the same adapter (a second Gmail inbox), give it an account label: it keeps its own secrets and grant. Its secrets are typed at the terminal: over the API and MCP this creates a pending approval, and the person who approves it with cardea approve types them. Never send a secret in the request.',
  input: connectInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(connectText),
  confirm: {
    required: () => true,
    describe: connectText,
    scriptable: false,
  },
  terminalSecrets: ({ adapter }, services) => services.channels?.secretFields(adapter) ?? [],
  terminalHelp: ({ adapter }, services) => services.channels?.connectHelp(adapter),
  async handler(ctx, { slug, adapter, account, settings }) {
    return changed(
      await channelsOf(ctx.services).connect(
        ctx.home,
        {
          slug,
          adapter,
          ...(account === undefined ? {} : { account }),
          settings: settings ?? {},
          secrets: ctx.secrets ?? new Map(),
        },
        changedBy(ctx),
      ),
    );
  },
};

const audienceInput = z.strictObject({
  slug: slugField,
  adapter: channelAdapterField,
  audience: z.enum(['operator_only', 'guests']),
  account: channelAccountField.optional(),
});

const audienceText = ({ slug, adapter, audience, account }: z.infer<typeof audienceInput>): string =>
  audience === 'guests'
    ? `Let anyone who writes to ${named(adapter, account)} talk with ${slug}: it then answers guests there, not only you.`
    : `Keep ${named(adapter, account)} on ${slug} to yourself: guests who write to it are no longer answered.`;

/** Widens a text channel to guests, or narrows it to the operator only. */
export const channelsAudienceOperation: Operation<typeof audienceInput, typeof changeOutput> = {
  name: 'channels.audience',
  description:
    'Set who a connected text channel serves: operator_only or guests. Widening to guests needs a person to approve it at the terminal (over the API and MCP it creates a pending approval); narrowing needs a confirmation. The next message is answered under the new audience, with no restart.',
  input: audienceInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: ({ audience }) => audience === 'guests',
  approvalRequiredWhenLabel: 'audience=guests',
  approvalSummary: byName(audienceText),
  confirm: {
    required: () => true,
    describe: audienceText,
    scriptable: ({ audience }) => audience !== 'guests',
  },
  async handler(ctx, { slug, adapter, audience, account }) {
    // An inside role answers the team only (PANT-3339): none of its channels is opened to guests.
    if (audience === 'guests' && (await roleAudienceOf(ctx.home, slug)) === 'inside') {
      throw new OperationError(insideRoleRefusal(slug, `opening ${named(adapter, account)} to guests`));
    }
    // The registry ran this only after the confirmation (or, to widen, the approval) was given.
    return changed(
      await channelsOf(ctx.services).audience(
        ctx.home,
        { slug, adapter, audience, ...(account === undefined ? {} : { account }) },
        confirmedBy(ctx),
      ),
    );
  },
};

const disconnectInput = z.strictObject({
  slug: slugField,
  adapter: channelAdapterField,
  account: channelAccountField.optional(),
});

/** Disconnects one text channel: its open sessions finish, then its entry, secrets and route go. */
export const channelsDisconnectOperation: Operation<typeof disconnectInput, typeof changeOutput> = {
  name: 'channels.disconnect',
  description:
    "Disconnect a text channel from a receptionist. Its open sessions finish and are recorded first; then its settings entry, its secrets and its route binding are removed. The receptionist's other channels keep running.",
  input: disconnectInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, adapter, account }) =>
      `Disconnect ${named(adapter, account)} from ${slug}: its open sessions finish, then its settings, secrets and route are removed.`,
    scriptable: true,
  },
  async handler(ctx, { slug, adapter, account }) {
    // The registry ran this only after the confirmation was given.
    return changed(
      await channelsOf(ctx.services).disconnect(
        ctx.home,
        { slug, adapter, ...(account === undefined ? {} : { account }) },
        confirmedBy(ctx),
      ),
    );
  },
};
