import { expect, it } from 'vitest';
import { fakeFlayr, install } from './flayr-fake.js';

it('S9.14 previews voice changes and applies only the reviewed content', async () => {
  const { bible } = fakeFlayr();
  const { read, preview, apply } = await install();
  bible.voice.gatewayVoice = 'second';
  await expect(apply()).rejects.toThrow(/Preview/);
  expect(await preview()).toMatch(/voice.*first.*second/);
  expect(read()?.manifest.voice?.voice).toBe('first');
  bible.voice.gatewayVoice = 'third';
  await expect(apply()).rejects.toThrow(/since preview/);
  expect(read()?.manifest.voice?.voice).toBe('first');
  await preview();
  expect(await apply()).toMatchObject({ changed: ['voice'] });
  expect(read()?.manifest.voice?.voice).toBe('third');
});
