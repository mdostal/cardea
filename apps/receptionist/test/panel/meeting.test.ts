// PANT-4315: what the side panel sees and does in the one meeting it is open in, over a running service: nothing of
// another meeting or another receptionist, the same rule on telling everybody, the operator's stop, and what guests
// said as marked outside text.
import { expect, it } from 'vitest';
import { OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../src/operator-address/port.js';
import { createPass, listPasses } from '../../src/panel/passes.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { meetingsHome, OTHER_SLUG, person } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';

const CODE = 'abc-defg-hij';
const ELSEWHERE = 'xyz-abcd-efg';
const HTML = '<img src=x onerror="alert(1)">';

async function running() {
  const home = await meetingsHome();
  await home.addJoiner();
  await home.addJoiner(undefined, OTHER_SLUG);
  await home.start();
  const url = home.started.at(-1)?.operatorUrl as string;
  const panel = (receptionist = SLUG) => {
    const { pass, record } = createPass(home.home, { receptionist, device: 'Chrome on Linux' });
    const call = async (name: string, body: object) => {
      const answer = await fetch(`${url}/api/v1/panel/${name}`, {
        method: 'POST',
        headers: { origin: url, 'content-type': 'application/json', authorization: `Bearer ${pass}` },
        body: JSON.stringify(body),
      });
      // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the route it called.
      return { status: answer.status, body: (await answer.json()) as any };
    };
    return { call, id: record.id };
  };
  /** Words as the running conversation writes them while the meeting is on (PANT-4247). */
  const said = (lines: [string, string, string | null][]) =>
    home.withStore(async (meetings, store) => {
      const [meeting] = (await meetings.list(5)).filter(({ state }) => state === 'in_meeting');
      if (meeting === undefined) throw new Error('no meeting is on');
      await store.run(
        `insert or ignore into meeting_live (call_id, meeting_id, contact_id, started_at, channel_id, runtime_id, model_id, rules_hash)
         values ('call-panel', ?, 'contact-1', ?, 'channel.test-meet', 'meeting', 'llm.test', 'hash')`,
        [meeting.id, new Date().toISOString()],
      );
      for (const [at, [role, text, speaker]] of lines.entries())
        await store.run(
          'insert into meeting_live_lines (call_id, idx, role, text, speaker, at_ms) values (?, ?, ?, ?, ?, ?)',
          ['call-panel', at, role, text, speaker, at * 1000],
        );
      return meeting.id;
    });
  return { home, panel, said };
}

it('sends it in after the yes, shows the words of this meeting as outside text, and stops', async () => {
  const { home, panel, said } = await running();
  try {
    const mine = panel();
    expect((await mine.call('meeting', { code: CODE })).body).toEqual({
      data: { state: 'not_here', from: null, lines: [], points: [] },
      untrusted: {},
    });
    // The yes names what happens; nothing is joined without it, or with another sentence.
    const asked = await mine.call('notes', { code: CODE });
    expect(asked.body.confirm).toMatch(/tells everybody there/);
    expect((await mine.call('notes', { code: CODE, confirm: 'yes' })).body).toEqual(asked.body);
    expect(await home.states()).toEqual([]);

    const sent = await mine.call('notes', { code: CODE, confirm: asked.body.confirm });
    expect(sent).toMatchObject({ status: 200, body: { sent: true } });
    await expect.poll(async () => (await mine.call('meeting', { code: CODE })).body.data.state).toBe('listening');
    expect(home.link.platformCalls).toBe(1);
    const media = home.link.media[0];
    await expect.poll(() => (media?.kind === 'text' ? media.spoken.join(' ') : '')).toMatch(/notes/i);

    const id = await said([
      ['party', HTML, '<b>Ada</b>'],
      ['assistant', 'I only take notes.', null],
    ]);
    const { data, untrusted } = (await mine.call('meeting', { code: CODE })).body;
    expect(data.lines).toMatchObject([{ by: 'guest' }, { by: 'cardea' }]);
    expect(untrusted['lines[0].text']).toMatchObject({ text: HTML, source: 'party' });
    expect(untrusted['lines[0].name']).toMatchObject({ text: '<b>Ada</b>' });
    expect(JSON.stringify(data)).not.toContain('Ada');
    expect(JSON.stringify({ data, untrusted })).not.toContain(id);

    // Another meeting, and another receptionist in this one, are told nothing.
    expect((await mine.call('meeting', { code: ELSEWHERE })).body.data.state).toBe('not_here');
    expect((await mine.call('stop', { code: ELSEWHERE })).body).toEqual({ stopped: false });
    const other = panel(OTHER_SLUG);
    expect((await other.call('meeting', { code: CODE })).body.data).toMatchObject({ state: 'not_here', lines: [] });
    expect((await other.call('stop', { code: CODE })).body).toEqual({ stopped: false });
    expect((await other.call('ask', { code: CODE, question: 'What was said?' })).status).toBe(400);
    expect((await mine.call('meeting', { code: CODE })).body.data.state).toBe('listening');

    // Somebody said "stop recording": the panel says so.
    await home.withStore((_m, store) =>
      store.run("update meeting_runs set silenced = 'caller' where meeting_id = ?", [id]),
    );
    expect((await mine.call('meeting', { code: CODE })).body.data.state).toBe('stopped');

    expect((await mine.call('stop', { code: CODE })).body).toEqual({ stopped: true });
    expect((await mine.call('meeting', { code: CODE })).body.data).toMatchObject({ state: 'not_here', lines: [] });
    expect(await home.states()).toEqual([['ended', 'operator']]);
    expect((await home.audit()).map(({ reason, surface }) => [reason, surface])).toEqual([
      ['join', 'api'],
      ['leave', 'api'],
    ]);
  } finally {
    await home.close();
  }
});

it('says first that an https address is needed, then gives the steps and files the manifest', async () => {
  const home = await meetingsHome();
  try {
    const show = async () => (await home.api('meetings.panel.show', { slug: SLUG })).body.data;
    const before = await show();
    expect(before).toMatchObject({ address: null, manifest: null, steps: [], passes: [] });
    expect(before.needs).toHaveLength(1);
    expect(before.needs[0]).toContain('https address');
    expect((await home.api('meetings.panel.set', { project_number: '123456789012' })).status).toBe(400);

    const system = await openSystemStore(home.home);
    await system.setInstallSetting(OPERATOR_PROVIDER_KEY, 'own_url', { surface: 'cli' });
    await system.setInstallSetting(OPERATOR_URL_KEY, 'https://desk.home.example:8443', { surface: 'cli' });
    await system.close();
    const after = await show();
    expect(after.address).toBe('https://desk.home.example:8443/meet-panel');
    expect(after.needs[0]).toContain('Workspace account');
    expect(after.steps.length).toBeGreaterThan(4);
    const { addOns } = JSON.parse(after.manifest);
    expect(addOns.meet.web).toMatchObject({
      sidePanelUrl: 'https://desk.home.example:8443/meet-panel',
      addOnOrigins: ['https://desk.home.example:8443'],
      supportsScreenSharing: false,
    });
    const set = await home.api('meetings.panel.set', { project_number: '123456789012' });
    expect(set.body.data).toEqual({ project_number: '123456789012', filed_as: 'meet-panel-deployment.json' });
    expect((await home.api('meetings.panel.set', { project_number: 'my-project' })).status).toBe(400);
    expect((await show()).project_number).toBe('123456789012');

    const { record } = createPass(home.home, { receptionist: SLUG, device: 'Chrome on Linux' });
    expect((await show()).passes).toEqual([
      { id: record.id, device: 'Chrome on Linux', created_at: record.createdAt, expires_at: record.expiresAt },
    ]);
    const { err } = await home.run(['meetings', 'panel', 'withdraw', OTHER_SLUG, record.id], person);
    expect(err).toContain('no such pass');
    await home.must(['meetings', 'panel', 'withdraw', SLUG, record.id]);
    expect(listPasses(home.home, SLUG)).toEqual([]);
  } finally {
    await home.close();
  }
});
