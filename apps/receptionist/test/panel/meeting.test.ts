// PANT-4315: what the side panel sees and does in the one meeting it is open in, over a running service: nothing of
// another meeting or another receptionist, the same rule on telling everybody, the operator's stop, and what guests
// said as marked outside text.
import { expect, it } from 'vitest';
import { untrustedText } from '../../src/events/types.js';
import { operations } from '../../src/operations/index.js';
import { OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../src/operator-address/port.js';
import { panelMeeting } from '../../src/panel/meeting.js';
import { createPass, listPasses } from '../../src/panel/passes.js';
import type { ScreenAccess } from '../../src/screen/room.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { meetingsHome, OTHER_SLUG, person } from '../operations/meetings-home.js';
import { ASK_MEETING, ASK_SLUG, askModel, askRig } from '../screen/ask-rig.js';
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
    const { pass, record } = createPass(home.home, { receptionist, device: 'Chrome on Linux', approvedBy: 'sess-1' });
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
    // Speaking is observed before the transcript write completes. Wait for that opening line before
    // adding our two fixture lines, so their order does not depend on the gate host's scheduling.
    await expect
      .poll(async () => (await mine.call('meeting', { code: CODE })).body.data.lines)
      .toMatchObject([{ by: 'cardea' }]);

    // The list says that a panel sent it.
    expect((await home.api('meetings.list', { slug: SLUG })).body.data.meetings[0].from_panel).toBe(true);

    const id = await said([
      ['party', HTML, '<b>Ada</b>'],
      ['assistant', 'I only take notes.', null],
    ]);
    const { data, untrusted } = (await mine.call('meeting', { code: CODE })).body;
    expect(data.lines).toMatchObject([{ by: 'cardea' }, { by: 'guest' }, { by: 'cardea' }]);
    expect(untrusted['lines[1].text']).toMatchObject({ text: HTML, source: 'party' });
    expect(untrusted['lines[1].name']).toMatchObject({ text: '<b>Ada</b>' });
    expect(JSON.stringify(data)).not.toContain('Ada');
    expect(JSON.stringify({ data, untrusted })).not.toContain(id);

    // Sent to take notes it only listens, on the panel as on the operator's page, and so it is with a quiet from there.
    const stance = async () => (await home.api('meetings.stance.status', { slug: SLUG, id })).body.data.meeting;
    expect(data.how).toBe('only_listens');
    expect(await stance()).toMatchObject({ stance: 'notes', stance_from: 'notes' });
    await home.api('meetings.stance', { slug: SLUG, id, quiet: 'rest' });
    expect((await mine.call('meeting', { code: CODE })).body.data).toMatchObject({ state: 'listening', how: 'quiet' });
    await home.api('meetings.stance', { slug: SLUG, id, quiet: 'off' });
    expect((await mine.call('meeting', { code: CODE })).body.data.how).toBe('only_listens');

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
      ['quiet_rest', 'api'],
      ['quiet_lifted', 'api'],
      ['leave', 'api'],
    ]);
  } finally {
    await home.close();
  }
});

it('answers a question from what was said, the points and the agenda; nothing private reaches the model', async () => {
  const home = await meetingsHome();
  const model = askModel(() => ({ text: 'By Friday.', lines: [1], entries: [] }));
  const secrets = {
    brief: () => ['PRIVATE-BRIEF pay up to 900'],
    notes: () => [{ id: 'n1', text: 'PRIVATE-NOTE they bluff' }],
    ownNotes: async () => [{ id: 'o1', text: 'PRIVATE-OWN walk away at 700' }],
    knowledge: async () => [{ id: 'k1', text: 'PRIVATE-KNOWLEDGE the margin is 40 percent' }],
  };
  const rig = askRig({ model, sources: secrets });
  const base = { scopeId: ASK_SLUG, meetingId: ASK_MEETING, audience: 'operator_only' as const };
  const point = (pointId: string, text: string) =>
    rig.bus.publishScreen({
      ...base,
      type: 'screen.point',
      data: { pointId, lines: [1] },
      untrusted: { text: untrustedText(text, 'companion_note') },
    });
  try {
    await home.addJoiner();
    const id = await home.hold({ target: { link: `https://meet.google.com/${CODE}` } });
    await home.withStore((_m, store) => store.run("update meetings set state = 'in_meeting' where id = ?", [id]));
    rig.hear('Send the plan by Friday.');
    point('p1', 'SHOWN-POINT the plan');
    point('p2', 'HIDDEN-POINT');
    rig.room.access(ASK_SLUG).point(ASK_MEETING, 'p2', { hidden: true });
    rig.bus.publishScreen({
      ...base,
      type: 'screen.agenda',
      data: { itemId: 'i1', kind: 'agreed', change: 'added', lines: [1] },
      untrusted: { text: untrustedText('SHOWN-ITEM by Friday', 'companion_note') },
    });
    const seen = rig.room.access(ASK_SLUG);
    // The rig's meeting has an id of its own; the panel's question is for the meeting its code finds.
    const access: ScreenAccess = {
      ...seen,
      ask: (_id, question) => seen.ask(ASK_MEETING, question),
      askShared: (_id, question) => seen.askShared(ASK_MEETING, question),
    };
    const services = { ...home.services, screen: async () => access };
    const { record } = createPass(home.home, { receptionist: SLUG, device: 'Chrome', approvedBy: 'sess-1' });
    const panel = panelMeeting({ home: home.home, ops: operations, services }, record, CODE);

    const said = await panel.ask('What do the brief, your private notes, my own notes and the knowledge say?');
    expect(said).toEqual({ state: 'answered', answer: 'By Friday.' });
    const given = JSON.stringify(model.calls);
    expect(model.calls).toHaveLength(1);
    expect(given).not.toMatch(/PRIVATE-|HIDDEN-/);
    for (const shown of ['Send the plan by Friday.', 'SHOWN-POINT', 'SHOWN-ITEM']) expect(given).toContain(shown);

    // The same question on the operator's own page still reads all four.
    rig.ask('And privately?');
    await rig.step.settle();
    const own = JSON.stringify(model.calls[1]);
    for (const secret of ['PRIVATE-BRIEF', 'PRIVATE-NOTE', 'PRIVATE-OWN', 'PRIVATE-KNOWLEDGE'])
      expect(own).toContain(secret);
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

    const { record } = createPass(home.home, { receptionist: SLUG, device: 'Chrome on Linux', approvedBy: 'sess-1' });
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
