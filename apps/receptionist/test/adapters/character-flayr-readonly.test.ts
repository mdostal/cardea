import { expect, it } from 'vitest';
import { fakeFlayr, install, KEY } from './flayr-fake.js';

it('S9.13 reads only library data and approved images, without leaking the bearer', async () => {
  const { requests } = fakeFlayr();
  const { preview, apply } = await install();
  await preview();
  await apply();
  for (const req of requests) {
    expect(req.method).toBe('GET');
    expect(req.path).toMatch(/^\/(api\/v2\/characters(\?status=all|\/two(\/bible|\/assets)?)|hero|smile)$/);
    expect(req.headers).toEqual(req.path.startsWith('/api') ? { Authorization: `Bearer ${KEY}` } : {});
  }
});
