// PANT-3537: how a receptionist thinks, as one part any page can show.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { changeFor, ThinkingPart, type ThinkingView, ThinksWith } from '../../src/thinking/ThinkingPart';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok, pending } from '../support/wizard';

const google = { adapter: 'llm.google', company: 'Google' };
const VIEW: ThinkingView = {
  receptionist: SLUG,
  mode: 'default',
  now: 'layered',
  front: { ...google, model: 'quick-1' },
  deep: { ...google, model: 'deep-1' },
  problem: null,
  quick_cost: 1.2,
  layered_cost: 7.4,
  talks: [
    { ...google, model: 'quick-0', wait_ms: 808, understood: 83, usual: false, cost: 0.6 },
    { ...google, model: 'quick-1', wait_ms: 1475, understood: 91, usual: true, cost: 1.2 },
  ],
  choices: [
    { ...google, model: 'deep-1', usual: true, ready: true, cost: 7.4 },
    { ...google, model: 'deep-2', usual: false, ready: true, cost: 5 },
    { adapter: 'llm.anthropic', company: 'Anthropic', model: 'other-1', usual: false, ready: false, cost: null },
  ],
  prices_as_of: '2026-12-25',
  next: '',
};

const show = (ui: React.ReactElement, view: ThinkingView = VIEW) => {
  const { client, seen } = clientOver({
    'settings.thinking': () => ok(view),
    'settings.set': () => pending('ap-0009'),
  });
  return { ...renderScreen(ui, { services: fakeServices({ client }) }), seen };
};

describe('PANT-3537 how it thinks', () => {
  it('shows the choice in force, both models and the cost; quick only waits for approval', async () => {
    const user = userEvent.setup();
    const { seen } = show(<ThinkingPart slug={SLUG} />);
    const part = await screen.findByRole('region', { name: 'How it thinks' });
    expect(part.textContent).toContain('quick-1 talks, deep-1 thinks behind it.');
    expect((within(part).getByRole('radio', { name: /deep thinker/ }) as HTMLInputElement).checked).toBe(true);
    expect(part.textContent).toContain('About $7.40 for 100 calls');
    expect(part.textContent).toContain('About $1.20 for 100 calls');
    const ask = within(part).getByRole('button', { name: 'Ask for approval' }) as HTMLButtonElement;
    expect(ask.disabled).toBe(true);

    await user.click(within(part).getByRole('radio', { name: /Quick only/ }));
    await user.click(ask);
    expect(await within(part).findByText(/Nothing changed yet/)).toBeTruthy();
    expect(seen.filter((one) => one.name === 'settings.set').at(-1)?.body).toEqual({
      slug: SLUG,
      key: 'brain.mode',
      value: 'quick',
    });
  });

  it('offers a quicker model with what it is like, and switches it on approval (PANT-3629)', async () => {
    const user = userEvent.setup();
    const { seen } = show(<ThinkingPart slug={SLUG} />);
    const talks = await screen.findByRole('group', { name: 'Who does the talking' });
    expect(talks.textContent).toContain('quick-0 (the quickest) Thinks for about 0.8 seconds before it answers');
    expect(talks.textContent).toContain('got 83 of 100 test questions right');
    expect((within(talks).getByRole('radio', { name: /quick-1/ }) as HTMLInputElement).checked).toBe(true);
    const ask = screen.getByRole('button', { name: 'Ask to switch the model' }) as HTMLButtonElement;
    expect(ask.disabled).toBe(true);
    await user.click(within(talks).getByRole('radio', { name: /quick-0/ }));
    await user.click(ask);
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(seen.filter((one) => one.name === 'settings.set').at(-1)?.body).toEqual({
      slug: SLUG,
      key: 'talk.model',
      value: 'quick-0',
    });
  });

  it('a model of a company with no key asks for the key first', async () => {
    const user = userEvent.setup();
    show(<ThinkingPart slug={SLUG} />);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Thinks behind it' }),
      'llm.anthropic/other-1',
    );
    expect(screen.getByText(/There is no Anthropic key here yet/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Ask for approval' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('turns a choice into the setting that stores it', () => {
    expect(changeFor(VIEW, 'layered', 'llm.google/deep-2')).toEqual({ key: 'brain.model', value: 'deep-2' });
    expect(changeFor(VIEW, 'layered', 'llm.anthropic/other-1')).toEqual({
      key: 'brain.model',
      value: 'llm.anthropic/other-1',
    });
    const other = { ...VIEW, deep: { ...google, model: 'deep-2' } };
    expect(changeFor(other, 'layered', 'llm.google/deep-1')).toEqual({ key: 'brain.model', value: 'default' });
    const quick = { ...VIEW, deep: null };
    expect(changeFor(quick, 'layered', 'llm.google/deep-1')).toEqual({ key: 'brain.model', value: 'default' });
  });

  it("an assistant's page names both models, or the one", async () => {
    show(<ThinksWith slug={SLUG} />);
    expect(await screen.findByText(/quick-1 talks, deep-1 thinks behind it/)).toBeTruthy();
    show(<ThinksWith slug={SLUG} />, { ...VIEW, now: 'quick', deep: null });
    await waitFor(() => expect(screen.getByText(/quick-1 does the talking and the thinking/)).toBeTruthy());
  });
});
