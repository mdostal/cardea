// C4.62: the card is made of the two lines the operator wrote for it and the endpoint's address. A
// receptionist full of marked strings, public ones too, has none of them on its card.
import { AgentCard } from '@a2a-js/sdk';
import { parseLegacyAgentCard } from '@a2a-js/sdk/compat/v0_3/client';
import { afterEach, describe, expect, it } from 'vitest';
import { NOT_FOUND_BODY } from '../../../../src/adapters/channel/a2a/endpoint.js';
import { send } from '../../../public/support.js';
import { ADDRESS, rigs } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

const SETTINGS = { name: 'Front desk of Example Works', description: 'Takes messages for the workshop.' };

describe('C4.62 the agent card', () => {
  it('the card comes from settings only', async () => {
    const r = await make({ settings: SETTINGS, memory: true });
    const memory = r.memory as NonNullable<typeof r.memory>;
    const graph = memory.graph?.('operator') as NonNullable<ReturnType<NonNullable<typeof memory.graph>>>;
    for (const visibility of ['public', 'private'] as const) {
      await graph.upsertNode({
        id: `faq-${visibility}`,
        kind: 'faq',
        title: `MARKED ${visibility} title`,
        body: `MARKED ${visibility} body`,
        visibility,
      });
    }
    await memory.put('note', 'MARKED note', { visibility: 'public' });
    const peer = await r.peer('MARKED label');
    await r.say(peer, 'MARKED message');

    const url = `${ADDRESS}/hooks/${r.routeId}/a2a`;
    const read = async (version?: string) => {
      const answer = await send(r.cardUrl, { headers: version === undefined ? {} : { 'a2a-version': version } });
      expect(answer.status).toBe(200);
      expect(answer.headers).toMatchObject({ 'content-type': 'application/json; charset=utf-8', vary: 'A2A-Version' });
      for (const marked of ['MARKED', peer.id, peer.token, r.slug]) expect(answer.body).not.toContain(marked);
      return JSON.parse(answer.body);
    };

    const now = await read('1.0');
    // The SDK reads back exactly what was served, so nothing in it is unknown to the protocol.
    const parsed = AgentCard.fromJSON(now);
    expect(AgentCard.toJSON(parsed)).toEqual(now);
    expect(now).toMatchObject({
      ...SETTINGS,
      supportedInterfaces: [
        { url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
        { url, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
      ],
      securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
      skills: [{ id: 'leave-a-message' }],
    });
    expect(parsed.capabilities).toMatchObject({ streaming: false, pushNotifications: false });
    expect(parsed.skills).toHaveLength(1);

    const before = await read();
    expect(Object.keys(before).sort()).toEqual(
      [
        'capabilities',
        'defaultInputModes',
        'defaultOutputModes',
        'description',
        'name',
        'preferredTransport',
        'protocolVersion',
        'security',
        'securitySchemes',
        'skills',
        'url',
        'version',
      ].sort(),
    );
    expect(before).toMatchObject({
      ...SETTINGS,
      url,
      protocolVersion: '0.3.0',
      capabilities: { streaming: false, pushNotifications: false },
      security: [{ bearer: [] }],
    });
    const legacy = parseLegacyAgentCard(before);
    expect(legacy).toMatchObject({ name: SETTINGS.name, skills: [{ id: 'leave-a-message' }] });
  });

  it('is not served without a public address', async () => {
    const r = await make();
    r.address.now = undefined;
    expect(await send(r.cardUrl)).toMatchObject({ status: 404, body: NOT_FOUND_BODY });
  });
});
