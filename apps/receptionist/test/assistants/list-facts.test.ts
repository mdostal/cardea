// PANT-3747: `receptionist.list` says what each receptionist does, for whom, who answers, whether there is a still
// picture, and which phone lines it has: worked out where nobody stored it, and only within the caller's reach.
import { describe, expect, it } from 'vitest';
import { withRegistry, writeAssistant, writePairing } from '../../src/assistants/store.js';
import { type Ask, asking, homeAcross } from '../calls-store/across.js';

interface Row {
  slug: string;
  job: string | null;
  audience: string | null;
  assistant: { id: string; name: string; picture: boolean } | null;
  line_ids: string[];
}
const list = async (ask: Ask) => ((await ask('receptionist.list', {})) as { receptionists: Row[] }).receptionists;

describe('the facts of receptionist.list (PANT-3747)', () => {
  it('gives job, audience, assistant and lines, and works out what no pairing says', async () => {
    const f = await homeAcross({ front: 'Example Studio', team: 'Example Studio', plain: 'Sample Bikes' });
    await writeAssistant(f.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    for (const [role, audience] of [
      ['front', 'outside'],
      ['team', 'inside'],
    ] as const) {
      await writePairing(f.home, { role, audience, defaultAssistant: 'ada', allowed: [] });
    }
    await withRegistry(f.home, (store) =>
      store.run(
        `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route)
           select '+14155550103', id, id, 'numbers.plivo', 'channel.phone-plivo', '1', 'route-1' from receptionists where slug = 'front'`,
      ),
    );
    const rows = await list(asking(f));
    const row = (slug: string) => rows.find((one) => one.slug === slug) as Row;
    expect(row('front')).toMatchObject({
      audience: 'outside',
      assistant: { id: 'ada', name: 'Ada', picture: false },
      line_ids: [expect.stringMatching(/^ln_[0-9a-f]+$/)],
    });
    expect(row('team')).toMatchObject({ audience: 'inside', assistant: { id: 'ada' }, line_ids: [] });
    expect(row('team').job).not.toBe(row('front').job);
    // Nobody paired this one: its job is worked out and it still lists.
    expect(row('plain').job).toEqual(expect.any(String));
    expect(row('plain').line_ids).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain('4155550103');
  });

  it('a limited sign-in gets only its own, with nothing of the others', async () => {
    const f = await homeAcross({ front: 'Example Studio', bikes: 'Sample Bikes' });
    const rows = await list(asking(f, ['front'], ['read']));
    expect(rows.map(({ slug }) => slug)).toEqual(['front']);
    expect(JSON.stringify(rows)).not.toMatch(/bikes/i);
  });
});
