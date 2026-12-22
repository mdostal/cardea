import { Secret } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { netcup } from '../../src/adapters/host/netcup.js';

const token = Secret.of('test-access-token');

it('reads only the requested SCP server state using a bearer token', async () => {
  const send = vi.fn(async () => Response.json({ id: 42, nickname: 'private', serverLiveInfo: { state: 'RUNNING' } }));
  await expect(netcup(send).inspect('42', token)).resolves.toEqual({ service: '42', state: 'RUNNING' });
  expect(send).toHaveBeenCalledWith('https://www.servercontrolpanel.de/scp-core/api/v1/servers/42', {
    redirect: 'error',
    signal: expect.any(AbortSignal),
    headers: { Authorization: 'Bearer test-access-token', Accept: 'application/json' },
  });
});

it.each(['0', '01', '2147483648', '../42'])('rejects invalid ID %s before sending credentials', async (id) => {
  const send = vi.fn<typeof fetch>();
  await expect(netcup(send).inspect(id, token)).rejects.toThrow('numeric Netcup server ID');
  expect(send).not.toHaveBeenCalled();
});

it.each([
  Response.json({ id: 43, serverLiveInfo: { state: 'RUNNING' } }),
  Response.json({ id: 42, serverLiveInfo: null }),
  Response.json({ id: 42, serverLiveInfo: { state: token.reveal() } }),
  new Response(token.reveal(), { status: 401 }),
])('rejects unverifiable state without disclosing provider data', async (response) => {
  await expect(netcup(async () => response).inspect('42', token)).rejects.toThrow(
    /^Could not verify Netcup server state\.$/,
  );
});
