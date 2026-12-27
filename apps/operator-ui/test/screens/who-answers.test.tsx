// PANT-3646: who answers the phone on How it runs, Cardea or an agent at Retell.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PhoneAgentOptions, PhoneAgentShown } from '../../src/api/operations';
import { channelName } from '../../src/records/plain';
import {
  ASK_TO_PUBLISH,
  ASK_TO_SWITCH,
  BEFORE_PUBLISHING,
  companyOf,
  GO_BACK,
  removedWords,
  WhoAnswers,
} from '../../src/screens/WhoAnswers';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok, pending } from '../support/wizard';

const OFFER = {
  adapter: 'phone_agent.retell',
  title: 'Phone agent run by Retell AI',
  cents_per_minute: 10.5,
  price_source: 'list price, checked 2026-12',
  audio_goes_to: 'Retell AI hears every call and keeps its transcript.',
  better: 'Answers quickly.',
  worse: 'Its own rules apply during the call.',
  sign_up_url: 'https://dashboard.retellai.com',
};

const CARDEA_ONLY: PhoneAgentOptions = {
  receptionist: SLUG,
  cardea: { runner: 'voice_runtime.xai_live', cost: 'xAI bills about 8 cents a minute.' },
  offers: [OFFER],
  adapter: null,
  voice: null,
  number: null,
  voices: [],
  numbers: [],
  reason: 'No phone agent is chosen.',
  monitor: '',
};

const RETELL: PhoneAgentOptions = {
  ...CARDEA_ONLY,
  adapter: 'phone_agent.retell',
  reason: null,
  voices: [
    { id: 'v-one', name: 'First voice' },
    { id: 'v-two', name: 'Second voice' },
  ],
  numbers: [
    { number: '+15555550142', taken: true },
    { number: '+15555550143', taken: false },
  ],
};

const NOTHING: PhoneAgentShown = {
  receptionist: SLUG,
  adapter: null,
  published: null,
  price: null,
  setup: null,
  monitor: '',
};

const show = (options: PhoneAgentOptions, shown: PhoneAgentShown = NOTHING) => {
  const { client, seen } = clientOver({
    'phone_agent.options': () => ok(options),
    'phone_agent.show': () => ok(shown),
    'settings.adapter': () => pending('ap-0101'),
    'phone_agent.publish': () => pending('ap-0102'),
  });
  return { ...renderScreen(<WhoAnswers slug={SLUG} />, { services: fakeServices({ client }) }), seen };
};

describe('PANT-3646 who answers the phone', () => {
  it('has Cardea chosen by default, and each choice says better, worse, cost and who hears it', async () => {
    show(CARDEA_ONLY);
    const part = await screen.findByRole('region', { name: 'Who answers the phone' });
    const cardea = within(part).getByRole('radio', { name: /Cardea \(recommended\)/ }) as HTMLInputElement;
    expect(cardea.checked).toBe(true);
    const retell = within(part).getByRole('radio', { name: /Retell AI/ }) as HTMLInputElement;
    expect(retell.checked).toBe(false);
    // The price and the words come from the adapter, through the operation.
    expect(retell.closest('label')?.textContent).toContain('About 10.5 cents a minute');
    expect(retell.closest('label')?.textContent).toContain(OFFER.audio_goes_to);
    expect(retell.closest('label')?.textContent).toContain(OFFER.better);
    expect(retell.closest('label')?.textContent).toContain(OFFER.worse);
    expect(cardea.closest('label')?.textContent).toContain('xAI bills about 8 cents a minute');
    expect(within(part).queryByRole('button', { name: ASK_TO_PUBLISH })).toBeNull();
  });

  it('choosing Retell only asks; nothing changes until a person approves', async () => {
    const user = userEvent.setup();
    const { seen } = show(CARDEA_ONLY);
    await user.click(await screen.findByRole('radio', { name: /Retell AI/ }));
    await user.click(screen.getByRole('button', { name: ASK_TO_SWITCH }));
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(seen.filter((one) => one.name === 'settings.adapter').at(-1)?.body).toEqual({
      slug: SLUG,
      capability: 'phone_agent',
      adapter: 'phone_agent.retell',
    });
  });

  it('with Retell chosen, asks for a voice and a number, says the three things, then asks to publish', async () => {
    const user = userEvent.setup();
    const { seen } = show(RETELL);
    const voice = await screen.findByRole('combobox', { name: '2. The voice' });
    const number = screen.getByRole('combobox', { name: '3. The number' });
    // A number a Cardea line answers cannot be picked; the free one is chosen.
    expect((number as HTMLSelectElement).value).toBe('+15555550143');
    expect((within(number).getByRole('option', { name: /\+15555550142/ }) as HTMLOptionElement).disabled).toBe(true);
    await user.selectOptions(voice, 'v-two');
    const note = screen.getByRole('note', { name: 'Before it takes calls' });
    for (const line of BEFORE_PUBLISHING('Retell AI')) expect(note.textContent).toContain(line);
    await user.click(screen.getByRole('button', { name: ASK_TO_PUBLISH }));
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(seen.filter((one) => one.name === 'phone_agent.publish').at(-1)?.body).toEqual({
      slug: SLUG,
      voice: 'v-two',
      number: '+15555550143',
    });
  });

  it('once published, shows the number to try, and going back only asks', async () => {
    const user = userEvent.setup();
    const { seen } = show(RETELL, {
      ...NOTHING,
      adapter: 'phone_agent.retell',
      published: {
        adapter: 'phone_agent.retell',
        agent_id: 'agent-1',
        number: '+15555550143',
        published_at: '2026-12-27T10:00:00Z',
      },
    });
    const call = await screen.findByRole('link', { name: '+15555550143' });
    expect(call.getAttribute('href')).toBe('tel:+15555550143');
    await user.click(screen.getByRole('button', { name: GO_BACK }));
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(seen.filter((one) => one.name === 'settings.adapter').at(-1)?.body).toEqual({
      slug: SLUG,
      capability: 'phone_agent',
      adapter: 'none',
    });
  });

  it('says what was removed at the company', () => {
    expect(companyOf(OFFER.title)).toBe('Retell AI');
    const removed = { adapter: OFFER.adapter, agent_id: 'agent-1', number: '+15555550143', detached: true };
    expect(removedWords({ ...removed, deleted: true }, 'Retell AI')).toBe(
      'Cardea answers again. The agent agent-1 was taken off +15555550143 and deleted at Retell AI.',
    );
    expect(removedWords({ ...removed, detached: false, deleted: false }, 'Retell AI')).toContain(
      'Nothing could be removed at Retell AI',
    );
  });

  it('labels a call answered at Retell in Conversations', () => {
    expect(channelName({ channel_id: 'phone_agent.retell', path: 'phone' })).toBe('Answered at Retell');
    expect(channelName({ channel_id: 'phone_agent.retell', path: null })).toBe('Answered at Retell');
  });
});
