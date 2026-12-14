// C4.51: pairing is off until a person at the terminal turns it on. Until then `link` and a star with
// six digits are ordinary conversation, and no code exists.
import { describe, expect, it } from 'vitest';
import { snapshot } from '../../settings/helpers.js';
import { MODEL_LINE, pairingRig } from './rig.js';

describe('C4.51 identity.self_pairing', () => {
  it('pairing is off until a person turns it on', async () => {
    const r = await pairingRig({ on: false });
    const chat = await r.chat();
    const call = await r.call();

    expect(await chat.write('link')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(await call.key('*123456')).toMatch(MODEL_LINE);
    expect(r.model.requests).toHaveLength(8);
    expect(await r.codes()).toEqual([]);

    // Over the API and MCP: a pending approval and nothing else, also with a typed confirmation.
    const before = await snapshot(r.h);
    const turnOn = { slug: 'studio', key: 'identity.self_pairing', value: 'true' };
    const pending = await r.h.api('settings.set', turnOn);
    expect(pending.statusCode).toBe(202);
    const { id } = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval;
    const viaMcp = await r.h.mcp.callTool('settings.set', turnOn);
    expect(viaMcp.isError).toBeFalsy();
    expect(viaMcp.content[0]?.text).toContain(id);
    expect(await snapshot(r.h)).toEqual(before);
    expect(await chat.write('link')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(await r.codes()).toEqual([]);

    // A script cannot answer the prompt.
    expect((await r.h.run(['settings', 'set', 'studio', 'identity.self_pairing', 'true', '--yes'])).code).toBe(1);
    expect(await snapshot(r.h)).toEqual(before);

    // A person can, and it holds for the next message and the next key with no restart.
    const asked = await r.h.run(['settings', 'set', 'studio', 'identity.self_pairing', 'true'], r.h.person);
    expect(asked.err).toBe('');
    expect(await r.codeFor(chat)).toMatch(/^\d{6}$/);
    const requests = r.model.requests.length;
    expect(await call.key('*12')).toBe('');
    expect(r.model.requests).toHaveLength(requests);
  });
});
