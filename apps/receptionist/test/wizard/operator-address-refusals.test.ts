import { expect, it } from 'vitest';
import { wizard } from './address-support.js';

it.each([
  ['funnel', 'tailscale', 'Funnel'],
  ['no-cert', 'tailscale', 'HTTPS certificates'],
  ['public', 'own_url', 'public address'],
])('S12.09 rejects %s before checking', async (mode, provider, reason) => {
  const h = await wizard(mode, provider);
  expect(h.notes).toContain(reason);
  expect(h.stored.provider).toBe('none');
  expect(h.statuses).toEqual([]);
  if (provider === 'tailscale') expect(h.calls()).not.toContain('serve --bg');
});
it('S12.09 public listener cannot spend the nonce and a wrong answer undoes serve', async () => {
  const h = await wizard('wrong');
  expect(h.statuses).toEqual([404, 403, 200, 403]);
  expect(h.calls()).toContain('serve --https=443 off');
  expect(h.stored.provider).toBe('none');
});
