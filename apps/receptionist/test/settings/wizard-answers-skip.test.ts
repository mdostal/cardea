import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { setupHome } from '../wizard/setup-support.js';

it('S11.07 setup --answers accepts nested and dotted skip flags without collecting input', async () => {
  const h = setupHome();
  const file = join(h.home, '..', 'setup.yaml');
  writeFileSync(
    file,
    `slug: studio
brand: Example Studio
blurb: Design consulting
recording.audio_default: false
phone:
  skip: true
where.skip: true
integrations.skip: true
character.skip: true
`,
  );
  const result = await h.run(['setup', '--answers', file], async () => {
    throw new Error('unexpected prompt');
  });
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
  expect(await h.settings('studio')).toMatchObject({ adapters: { numbers: null, llm: null, calendar: null } });
});
