// `character.flayr.status` and `character.flayr.unlink` (s20-flayr-link): the install's one linked Flayr account.
// Starting a link is no operation (written exclusion `character.flayr.link`): a person starts it at the terminal
// or in the signed-in browser. Neither operation returns the key; status says only whether one is held.
import { z } from 'zod';
import { flayrBaseUrl, flayrLinked } from '../../character/flayr-account.js';
import { unlinkFlayr } from '../../character/flayr-link.js';
import type { Operation } from '../types.js';

const empty = z.strictObject({});
const statusOutput = z.strictObject({ linked: z.boolean(), base_url: z.string() });
const unlinkOutput = z.strictObject({ unlinked: z.boolean(), revoked: z.boolean(), next: z.string() });

export const characterFlayrStatusOperation: Operation<typeof empty, typeof statusOutput> = {
  name: 'character.flayr.status',
  description:
    'Say whether this install has a linked Flayr account, and which Flayr address it uses. Never shows the key.',
  input: empty,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    return { linked: await flayrLinked(ctx.home), base_url: await flayrBaseUrl(ctx.home) };
  },
};

export const characterFlayrUnlinkOperation: Operation<typeof empty, typeof unlinkOutput> = {
  name: 'character.flayr.unlink',
  description:
    "Unlink this install's Flayr account: ask Flayr to revoke the key, then delete it (also any receptionist's older key). Characters already imported stay. Requires terminal confirmation or approval.",
  input: empty,
  output: unlinkOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  installWide: true,
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () => "Unlink this install's Flayr account and delete its key.",
    scriptable: false,
  },
  async handler(ctx) {
    const { linked, revoked } = await unlinkFlayr(ctx.home);
    return {
      unlinked: linked,
      revoked,
      next:
        linked && !revoked
          ? 'Flayr did not confirm the revoke; remove the key in your Flayr account too.'
          : 'cardea character flayr link',
    };
  },
};

export const CHARACTER_FLAYR_OPERATIONS = [characterFlayrStatusOperation, characterFlayrUnlinkOperation] as const;
