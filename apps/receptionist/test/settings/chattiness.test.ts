// PANT-2720 (D80): `chattiness` is one key of `settings.set`, the same on the CLI, the operator API and
// the MCP server (D27). It is a manner and widens nothing, so no surface asks for an approval (D41).
import { describe, expect, it } from 'vitest';
import { CHATTINESS } from '../../src/contracts/index.js';
import { operations } from '../../src/operations/index.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { channelsHome } from '../channels/harness.js';
import { onCleanup } from '../store/fixtures.js';

const stored = async (h: { stored(name: string): Promise<{ document: unknown }> }) =>
  ((await h.stored('studio')).document as { chattiness?: string }).chattiness;

describe('PANT-2720 chattiness setting', () => {
  it('is set on the CLI, the API and the MCP server, with no approval', async () => {
    const h = await channelsHome();
    onCleanup(() => h.close());
    const set = operations.get('settings.set');
    expect(set?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    expect(set?.description).toContain('chattiness');
    expect(protectedBlockOf('chattiness')).toBeUndefined();
    for (const value of CHATTINESS) {
      expect(set?.approvalRequiredWhen?.({ slug: 'studio', key: 'chattiness', value } as never)).toBeFalsy();
    }

    // Not chosen: nothing is stored, and the character's manner or `normal` applies.
    expect(await stored(h)).toBeUndefined();
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^chattiness +not_chosen$/m);

    const cli = await h.run(['settings', 'set', 'studio', 'chattiness', 'chatty']);
    expect(cli.err).toBe('');
    expect(cli.code).toBe(0);
    expect(await stored(h)).toBe('chatty');

    const api = await h.api('settings.set', { slug: 'studio', key: 'chattiness', value: 'brief' });
    expect(api.statusCode).toBe(200);
    expect(await stored(h)).toBe('brief');

    const mcp = await h.mcp.callTool('settings.set', { slug: 'studio', key: 'chattiness', value: 'normal' });
    expect(mcp.isError).toBeFalsy();
    expect(mcp.content[0]?.text).not.toContain('pending_approval');
    // `normal` is stored, so it also overrides a chatty character.
    expect(await stored(h)).toBe('normal');
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^chattiness +normal$/m);

    // Each change is one audit row with the surface it came from and the two values.
    const rows = (await h.audit('studio')).filter((row) => row.setting_key === 'chattiness');
    expect(rows.map((row) => [row.surface, row.from_value, row.to_value])).toEqual([
      ['cli', 'not_chosen', 'chatty'],
      ['api', 'chatty', 'brief'],
      ['mcp', 'brief', 'normal'],
    ]);
  });

  it('refuses a value that is not a level and changes nothing', async () => {
    const h = await channelsHome();
    onCleanup(() => h.close());
    const refused = await h.run(['settings', 'set', 'studio', 'chattiness', 'pushover']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('brief, normal, chatty');
    expect((await h.api('settings.set', { slug: 'studio', key: 'chattiness', value: 'loud' })).statusCode).toBe(400);
    expect(await stored(h)).toBeUndefined();
  });
});
