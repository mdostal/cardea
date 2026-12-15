import { expect, it } from 'vitest';
import { bookingOf } from '../../src/settings/schema.js';
import { channelsHome } from '../channels/harness.js';
import { onCleanup } from '../store/fixtures.js';

it.each(['api', 'mcp'])('S6.04 %s leaves booking.mode at hold until terminal approval', async (surface) => {
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const input = { slug: 'studio', key: 'booking.mode', value: 'book' };
  const mode = async () => bookingOf((await h.stored('studio')).document as Parameters<typeof bookingOf>[0]).mode;
  expect(await mode()).toBe('hold');
  const response =
    surface === 'api'
      ? (await h.api('settings.set', input)).json()
      : JSON.parse((await h.mcp.callTool('settings.set', input)).content[0]?.text ?? '{}');
  const { id } = response.data.pending_approval;
  expect((await h.api('approvals.list', {})).json().data.approvals).toMatchObject([{ id, operation: 'settings.set' }]);
  expect(await mode()).toBe('hold');
  expect((await h.run(['approve', id], h.person)).code).toBe(0);
  expect(await mode()).toBe('book');
});
