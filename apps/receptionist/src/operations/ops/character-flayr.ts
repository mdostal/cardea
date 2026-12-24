// `character.flayr.status` and `character.flayr.unlink` (s20-flayr-link): the install's one linked Flayr account.
// Starting a link is no operation (written exclusion `character.flayr.link`): a person starts it at the terminal
// or in the signed-in browser. Neither operation returns the key; status says only whether one is held.
// `character.flayr.list` and `character.flayr.still` (s20-flayr-pick-import) read the linked account's characters
// for "Add from Flayr": names are outside text (`untrusted`), stills pass the image byte checks or are refused.
import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { flayrStill, listFlayr } from '../../adapters/character/flayr.js';
import { FlayrCannotExportError } from '../../adapters/character/flayr-http.js';
import { flayrBaseUrl, flayrLinked, readFlayrKey } from '../../character/flayr-account.js';
import { unlinkFlayr } from '../../character/flayr-link.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';

export const FLAYR_NOT_LINKED = 'No Flayr account is linked. Link it: cardea character flayr link';

/** The install's Flayr key and address, or the plain refusal when no account is linked. */
export async function linkedFlayr(home: HomePath): Promise<{ key: Secret; base: string }> {
  const key = await readFlayrKey(home);
  if (!key) throw new RefusedOperationError(FLAYR_NOT_LINKED);
  return { key: Secret.of(key), base: await flayrBaseUrl(home) };
}

/**
 * Runs one Flayr read and says plainly why it failed. A 402 or 429 (no export quota) gets its own sentence and
 * is not asked again. The adapter's messages are fixed text, never Flayr's own words, so they reach API and
 * browser callers as a refusal; anything else (a file or network error) stays a plain failure.
 */
export async function fromFlayr<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    if (error instanceof FlayrCannotExportError) throw new RefusedOperationError(error.message);
    if (error instanceof Error && /^(?:Invalid )?Flayr\b/.test(error.message))
      throw new RefusedOperationError(error.message);
    throw new OperationError('Flayr read failed.');
  }
}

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

const listOutput = z.strictObject({
  characters: z.array(z.strictObject({ id: z.string(), name: untrusted(z.string(), { source: 'operator' }) })),
  next: z.string(),
});

export const characterFlayrListOperation: Operation<typeof empty, typeof listOutput> = {
  name: 'character.flayr.list',
  description:
    "List the characters of this install's linked Flayr account, to import one with `character.import --flayr <id>`. Reads only; spends nothing on Flayr.",
  input: empty,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const { key, base } = await linkedFlayr(ctx.home);
    const characters = await fromFlayr(() => listFlayr(key, base));
    return { characters, next: 'cardea character import --flayr <id>' };
  },
};

const stillInput = z.strictObject({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
const stillOutput = z.strictObject({ preview: z.string().nullable() });

export const characterFlayrStillOperation: Operation<typeof stillInput, typeof stillOutput> = {
  name: 'character.flayr.still',
  description:
    "A linked Flayr character's hero picture, as a data URL, or null when it has none. A picture that is not a PNG, JPEG or WebP image is refused.",
  input: stillInput,
  output: stillOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { id }) {
    const { key, base } = await linkedFlayr(ctx.home);
    return { preview: await fromFlayr(() => flayrStill(key, id, base)) };
  },
};

export const CHARACTER_FLAYR_OPERATIONS = [
  characterFlayrStatusOperation,
  characterFlayrUnlinkOperation,
  characterFlayrListOperation,
  characterFlayrStillOperation,
] as const;
