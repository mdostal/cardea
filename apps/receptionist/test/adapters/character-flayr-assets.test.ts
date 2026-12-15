import { expect, it } from 'vitest';
import { fakeFlayr, install } from './flayr-fake.js';

it('S9.12 refuses redirects, private addresses, HTTP and disguised HTML independently', async () => {
  const { assets, requests } = fakeFlayr();
  for (const url of [
    'https://images.example/redirect',
    'https://images.example/html',
    'https://[::1]/local',
    'http://images.example/insecure',
  ])
    assets.push({ role: 'expression', approved: true, url });
  const { read } = await install();
  expect(read()?.images).toHaveLength(2);
  expect(requests.filter((r) => !r.path.startsWith('/api')).map((r) => r.path)).toEqual([
    '/hero',
    '/smile',
    '/redirect',
    '/html',
  ]);
});
