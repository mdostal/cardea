// S23.32 (s23-setting-and-approval, PANT-3499, D110, D41): "improve for others" in a signed-in browser. Switching the
// setting on and approving one share each only ask, wait for Approve in the page, and apply after that one click.
// Invented slugs and lessons only; no network.
import { describe, expect, it } from 'vitest';
import { APPROVAL_ROUTE } from '../../src/control/ui/person-route.js';
import { LESSON_FORMAT, lessonFileText } from '../../src/share/lesson.js';
import { addShare, readShare, readShareOn, withShareStore } from '../../src/share/store.js';
import { initialised, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { STYLE_NOTE } from './fixtures.js';

async function browser() {
  const home = await initialised();
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  const post = async (url: string, payload: object) => {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  return {
    home,
    op: (name: string, input: object) => post(`/api/v1/operations/${name}`, input),
    decide: (id: string, decision: string) => post(APPROVAL_ROUTE, { id, decision }),
  };
}

describe('S23.32 improve for others in the browser', () => {
  it('switching on waits for Approve in the page, shows the help, and applies after one click', async () => {
    const { home, op, decide } = await browser();
    const listed = await op('share.list', {});
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.data.on).toBe(false);

    const asked = await op('share.set', { on: true });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    expect(await withShareStore(home, readShareOn)).toBe(false);

    const shown = await decide(id, 'show');
    expect(shown.body).toMatchObject({ terminal_only: false });
    expect(JSON.stringify(shown.body)).toContain('Cardea sends nothing itself.');
    expect(await withShareStore(home, readShareOn)).toBe(false);

    const approved = await decide(id, 'approve');
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await withShareStore(home, readShareOn)).toBe(true);
  });

  it('approving one share in the page needs that click, and applies only to that share and hash', async () => {
    const { home, op, decide } = await browser();
    const id = '00000000000000e1';
    const hash = await withShareStore(home, (store) =>
      addShare(
        store,
        {
          id,
          receptionist: 'studio',
          body: lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [STYLE_NOTE] }),
          kinds: ['style_note'],
          sources: ['v1'],
        },
        { at: 1, via: 'cli' },
      ),
    );
    const asked = await op('share.approve', { id, hash });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body.data.pending_approval.summary).toBe(
      `Approve share ${id} with hash ${hash} for improve for others`,
    );
    const state = async () => (await withShareStore(home, (store) => readShare(store, id)))?.state;
    expect(await state()).toBe('waiting');

    const approved = await decide(asked.body.data.pending_approval.id, 'approve');
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await state()).toBe('approved');
    const audit = await withShareStore(home, (store) =>
      store.all<{ via: string; hash: string }>("select via, hash from share_audit where action = 'approved'"),
    );
    expect(audit).toEqual([{ via: 'api', hash }]);
  });
});
