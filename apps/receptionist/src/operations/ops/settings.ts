// The settings operations (R0.15): show and change the settings of one receptionist, and the
// install-level settings. The confirmation rules are the `confirm` declarations below: raising the
// level, letting the receptionist respond and choosing an adapter each need one (B5.3, B5.15), and
// how it was given goes into the audit row. A recording or safety key is protected (B5.24, B5.27):
// every change of one needs a person at the prompt, and no script, API or MCP call can give that.
// No output holds a secret.
import { z } from 'zod';
import { type ProtectedBlock, protectedBlockOf } from '../../settings/protected.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
});

const showInput = z.strictObject({ slug: slugField });

const showOutput = z.strictObject({
  receptionist: z.string(),
  revision: z.number(),
  settings: z.array(z.strictObject({ setting: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) })),
  adapters: z.array(z.strictObject({ capability: z.string(), adapter: z.string().nullable(), settings: z.string() })),
});

/** Shows every setting of one receptionist and the adapter of every capability. */
export const settingsShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'settings.show',
  description:
    'Show the settings of a receptionist: its type, level, response rules and reserved blocks, and the adapter of every capability. Secrets are never shown.',
  input: showInput,
  output: showOutput,
  scopes: ['read'],
  async handler(ctx, { slug }) {
    const result = await ctx.services.showSettings(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, revision, settings, adapters } = result;
    return { receptionist, revision, settings, adapters };
  },
};

const changeOutput = z.strictObject({
  receptionist: z.string(),
  setting: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
});

const setInput = z.strictObject({ slug: slugField, key: z.string().min(1).max(96), value: z.string().max(256) });

const RAISES: Readonly<Record<string, { value: string; what: string }>> = {
  level: {
    value: 'responding',
    what: 'Raise the level to responding: the receptionist can then be allowed to talk with callers.',
  },
  'response_rules.may_respond': {
    value: 'true',
    what: 'Let the receptionist respond to callers on its own.',
  },
};

/** What a change of each protected block does, as the person confirming reads it. */
const PROTECTED: Readonly<Record<ProtectedBlock, string>> = {
  recording: 'Change how calls on this receptionist are recorded or announced.',
  safety: 'Change the fixed conversation rules (the safety block); the rules hash changes.',
};

const protectedChange = (key: string): string | undefined => {
  const block = protectedBlockOf(key);
  return block === undefined ? undefined : PROTECTED[block];
};

/** Sets one setting of one receptionist. */
export const settingsSetOperation: Operation<typeof setInput, typeof changeOutput> = {
  name: 'settings.set',
  description:
    'Set one setting of a receptionist: type, level, response_rules.may_respond, a recording key, or the safety block (safety.rules_version, safety.operator_segments.add, safety.operator_segments.remove). Raising the level or letting it respond needs a confirmation; any recording or safety change needs a person to confirm it in an interactive terminal.',
  input: setInput,
  output: changeOutput,
  scopes: ['write'],
  confirm: {
    required: ({ key, value }) => RAISES[key]?.value === value || protectedChange(key) !== undefined,
    describe: ({ slug, key }) =>
      `${protectedChange(key) ?? RAISES[key]?.what ?? 'Change this setting.'} Receptionist: ${slug}.`,
    scriptable: ({ key }) => protectedChange(key) === undefined,
  },
  async handler(ctx, { slug, key, value }) {
    const result = await ctx.services.setSetting(ctx.home, { slug, key, value }, changedBy(ctx));
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return { receptionist, setting, changed, revision, next: `cardea settings show ${receptionist}` };
  },
};

const NONE = 'none';

const adapterInput = z.strictObject({
  slug: slugField,
  capability: z.string().regex(/^[a-z][a-z_]{0,31}$/, 'a capability id looks like memory; run cardea adapters list'),
  adapter: z.union([
    z.literal(NONE),
    z
      .string()
      .max(64)
      .regex(
        /^[a-z][a-z_]*\.[a-z0-9][a-z0-9_-]*$/,
        'an adapter id looks like memory.builtin, or none; run cardea adapters list',
      ),
  ]),
});

/** Chooses the adapter of one capability of one receptionist, or none. */
export const settingsAdapterOperation: Operation<typeof adapterInput, typeof changeOutput> = {
  name: 'settings.adapter',
  description:
    'Choose the adapter a receptionist uses for a capability, or none. The data of the adapter in use until now stays at rest where it is and is not read; the new adapter receives all writes from now on.',
  input: adapterInput,
  output: changeOutput,
  scopes: ['admin'],
  confirm: {
    // Whether an adapter is replaced is only known once the settings are read, so every choice is confirmed.
    required: () => true,
    describe: ({ slug, capability, adapter }) =>
      `Change the ${capability} adapter of ${slug} to ${adapter}: the data of the adapter in use until now stays at rest where it is and is not read, and the new adapter receives all writes from now on.`,
    scriptable: true,
  },
  async handler(ctx, { slug, capability, adapter }) {
    const result = await ctx.services.setAdapter(
      ctx.home,
      { slug, capability, adapter: adapter === NONE ? null : adapter },
      changedBy(ctx),
    );
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return { receptionist, setting, changed, revision, next: `cardea settings show ${receptionist}` };
  },
};

const installShowInput = z.strictObject({});

const installShowOutput = z.strictObject({ public_base_url: z.string().nullable() });

/** Shows the install-level settings. */
export const settingsInstallShowOperation: Operation<typeof installShowInput, typeof installShowOutput> = {
  name: 'settings.install.show',
  description: 'Show the install-level settings: public_base_url, the https address callers and carriers reach.',
  input: installShowInput,
  output: installShowOutput,
  scopes: ['read'],
  async handler(ctx) {
    const result = await ctx.services.showInstallSettings(ctx.home);
    if (!result.ok) throw new OperationError(result.reason);
    return { public_base_url: result.public_base_url };
  },
};

const installSetInput = z.strictObject({ key: z.string().min(1).max(64), value: z.string().max(2048) });

const installSetOutput = z.strictObject({ setting: z.string(), changed: z.boolean(), next: z.string() });

/** Sets one install-level setting. */
export const settingsInstallSetOperation: Operation<typeof installSetInput, typeof installSetOutput> = {
  name: 'settings.install.set',
  description:
    'Set an install-level setting. public_base_url must be an https URL with no credentials, query or fragment.',
  input: installSetInput,
  output: installSetOutput,
  scopes: ['admin'],
  async handler(ctx, { key, value }) {
    const result = await ctx.services.setInstallSetting(ctx.home, { key, value }, changedBy(ctx));
    if (!result.ok) throw new OperationError(result.reason);
    return { setting: result.setting, changed: result.changed, next: 'cardea settings install show' };
  },
};
