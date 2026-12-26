import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { settingsWizardOperation } from '../../../receptionist/src/operations/ops/settings.ts';
import type { Confirm } from '../../src/api/client';
import { FINISHED_TITLE, finishedCommands } from '../../src/wizard/Finished';
import { APPROVALS_PATH, Review, WAITING } from '../../src/wizard/Review';
import { Wizard } from '../../src/wizard/Wizard';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, fakePlan, needsConfirm, ok, pending, type Reply } from '../support/wizard';

const LINES = ['Create receptionist front-desk', 'Tone: plain'];
const CONFIRM_TEXT = 'apply the wizard answers to front-desk';

function renderReview(reply: (body: Record<string, unknown>) => Reply) {
  const { client, seen: all } = clientOver({ 'settings.wizard': reply });
  const apply = (confirm: Confirm) =>
    client.call('settings.wizard', { slug: 'front-desk', capability: 'llm', tone: 'plain' }, { confirm });
  const rendered = renderScreen(<Review cards={[{ title: 'Model', lines: LINES }]} label="Apply" apply={apply} />, {
    services: fakeServices({ client }),
  });
  return {
    get seen() {
      return all.filter((request) => request.name === 'settings.wizard');
    },
    ...rendered,
  };
}

describe('UI.78 review', () => {
  it('apply, confirm and pending approval', async () => {
    const user = userEvent.setup();

    // What will be created or changed, then success.
    const done = renderReview(() => ok({ receptionist: 'front-desk', next: 'cardea doctor' }));
    // One card per section; a capability no adapter serves is no decision and is not listed (PANT-3165).
    const changes = within(screen.getByRole('region', { name: 'Changes' }));
    expect(changes.getByRole('region', { name: 'Model' })).toBeTruthy();
    expect(changes.getAllByRole('listitem').map((item) => item.textContent)).toEqual(LINES);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect((await screen.findByText(/Applied\./)).textContent).toContain('Next: cardea doctor');
    expect(done.seen).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    done.unmount();

    // A confirmation request: the exact text is shown, and the call is resent with it.
    let first = true;
    const confirmed = renderReview(() => {
      if (first) {
        first = false;
        return needsConfirm(CONFIRM_TEXT);
      }
      return ok({ receptionist: 'front-desk' });
    });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Confirm' });
    expect(within(dialog).getByText(CONFIRM_TEXT)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Applied\./)).toBeTruthy();
    expect(confirmed.seen.map((request) => request.body.confirm)).toEqual([undefined, CONFIRM_TEXT]);
    expect(confirmed.seen[1]?.body).toEqual({ ...confirmed.seen[0]?.body, confirm: CONFIRM_TEXT });
    confirmed.unmount();

    // A 202: waiting for approval, with the id and a link; nothing applied.
    const waiting = renderReview(() => pending('ap-0001'));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect((await screen.findByText(new RegExp(WAITING))).textContent).toBe(`${WAITING}. Nothing changed yet.`);
    expect(WAITING).toBe('Waiting for approval');
    expect(waiting.container.querySelector('[data-approval]')?.getAttribute('data-approval')).toBe('ap-0001');
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.queryByText(/Applied\./)).toBeNull();
    await user.click(screen.getByRole('link', { name: 'See approvals' }));
    expect(waiting.location.history.at(-1)).toBe(APPROVALS_PATH);
  });
});

describe('a new receptionist', () => {
  it('is created by one receptionist.add call with the whole answers document', async () => {
    const user = userEvent.setup();
    const plan = fakePlan(() => true);
    const { client, seen } = clientOver({
      'wizard.next': (body) => ok(plan(body as { answers: Record<string, string | boolean> })),
      'receptionist.add': () => ok({ slug: 'front-desk', recovered: false, next: 'cardea receptionist list' }),
    });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'front-desk');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('textbox', { name: /Account name/ });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Create' }));

    // PANT-3321: the review gives way to a finished page with the key commands and a button to talk.
    expect(await screen.findByRole('heading', { name: FINISHED_TITLE })).toBeTruthy();
    expect(screen.queryByText(/Applied\./)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    const commands = within(screen.getByRole('list', { name: 'Commands' }));
    expect(commands.getAllByRole('listitem').map((item) => item.querySelector('code')?.textContent)).toEqual([
      'cardea start',
      'cardea talk front-desk',
      'cardea doctor',
      'cardea settings wizard front-desk',
    ]);
    expect(screen.getByRole('region', { name: 'Call your assistants' })).toBeTruthy();

    // One transactional apply: no second write a retry could repeat, and no protected value in it.
    const writes = seen.filter((request) => ['receptionist.add', 'settings.wizard'].includes(request.name));
    expect(writes.map((request) => request.name)).toEqual(['receptionist.add']);
    expect(writes[0]?.body).toMatchObject({ slug: 'front-desk', tone: 'plain', account: 'acct-example' });
    expect(Object.keys(writes[0]?.body ?? {})).not.toContain('access');
  });
});

describe('PANT-3397 a setup that waits for approval', () => {
  it('goes on to the finished page once it is approved here, with the roles it made', async () => {
    const user = userEvent.setup();
    const plan = fakePlan(() => true);
    const { client } = clientOver({
      'wizard.next': (body) => ok(plan(body as { answers: Record<string, string | boolean> })),
      'receptionist.add': () => pending('ap-0009'),
    });
    const approve = async () => ({
      data: {
        slug: 'front-desk',
        next: 'cardea doctor',
        roles: [
          { slug: 'front-desk', role: 'Front desk', assistants: ['Nora'], key_commands: [] },
          { slug: 'front-desk-sales', role: 'Sales', assistants: ['Ada'], key_commands: [] },
        ],
      },
      untrusted: {},
    });
    renderScreen(<Wizard />, { services: fakeServices({ client, person: { approve } }) });
    await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'front-desk');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('textbox', { name: /Account name/ });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Create' }));
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('list', { name: 'What was made' })).textContent).toContain('Sales: Ada');
  });
});

describe('PANT-3321 finished commands', () => {
  it('adds the voice command with browser voice and never repeats the suggested next command', () => {
    expect(finishedCommands('front-desk', true, 'cardea doctor').map((entry) => entry.command)).toEqual([
      'cardea start',
      'cardea talk front-desk',
      'cardea talk front-desk --voice',
      'cardea doctor',
      'cardea settings wizard front-desk',
    ]);
    expect(finishedCommands('front-desk', false, null)).toHaveLength(4);
  });
});

describe('one capability', () => {
  it('is reconfigured with the answers where the real settings.wizard takes them', async () => {
    const user = userEvent.setup();
    const plan = fakePlan(() => true);
    const { client, seen } = clientOver({
      'wizard.next': (body) => ok(plan(body as { answers: Record<string, string | boolean> })),
      'settings.wizard': () => pending('ap-0002'),
    });
    renderScreen(<Wizard slug="front-desk" capability="llm" />, { services: fakeServices({ client }) });
    await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'other');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('textbox', { name: /Account name/ });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const buttons = await screen.findAllByRole('button');
    await user.click(buttons.at(-1) as HTMLElement);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    const sent = seen.find((request) => request.name === 'settings.wizard')?.body;
    // No answer can point the change at another receptionist than the one on screen.
    expect(sent).toMatchObject({ slug: 'front-desk', capability: 'llm', tone: 'plain' });
    expect(settingsWizardOperation.input.safeParse(sent).success).toBe(true);
  });
});

it('a settings change says that it is saved, or that nothing changed, with a way on (PANT-3608)', async () => {
  const user = userEvent.setup();
  for (const changed of [true, false]) {
    const { client } = clientOver({ 'settings.wizard': () => ok({ receptionist: 'front-desk', changed }) });
    const rendered = renderScreen(
      <Review
        cards={[{ title: 'Model', lines: LINES }]}
        label="Apply"
        apply={(confirm) => client.call('settings.wizard', { slug: 'front-desk', capability: 'llm' }, { confirm })}
        after={(is) => <p>{is ? 'Saved. It is in use now.' : 'Nothing changed.'}</p>}
      />,
      { services: fakeServices({ client }) },
    );
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(changed ? 'Saved. It is in use now.' : 'Nothing changed.')).toBeTruthy();
    expect(screen.queryByText(/Applied\./)).toBeNull();
    rendered.unmount();
  }
});
