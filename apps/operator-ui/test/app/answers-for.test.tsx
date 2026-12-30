// PANT-4260: whom a receptionist answers for is changed in Settings, to Personal and back, as a request a signed-in
// person approves. Invented names only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const text = (value: string) => ({ text: value, source: 'operator' as const, truncated: false });

function install(brands: string[]) {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'receptionist.list': () => ({
      kind: 'done',
      data: { receptionists: brands.map((_, i) => ({ slug: `desk-${i}`, named: false })) },
      untrusted: Object.fromEntries(
        brands.flatMap((brand, i) => [
          [`receptionists[${i}].brand`, text(brand)],
          [`receptionists[${i}].name`, text(`Desk ${i}`)],
        ]),
      ),
    }),
    'settings.show': () => ({ receptionist: 'desk-0', settings: [], adapters: [], warnings: [] }),
    'receptionist.answers_for': ({ slug, personal, name }: { slug: string; personal: boolean; name: string }) => {
      const brand = personal ? (name ? `Personal: ${name}` : 'Personal') : name;
      const was = brands[0];
      for (const [i, one] of brands.entries()) if (one === was) brands[i] = brand;
      return { receptionist: slug, answers_for: null, personal, changed: [slug] };
    },
  } as unknown as Handlers);
  return {
    services: fakeServices({ client }),
    asked: () => calls.filter((c) => c.name === 'receptionist.answers_for'),
  };
}

const card = () => screen.findByRole('region', { name: 'Who it answers for' });

describe('PANT-4260 who it answers for, in Settings', () => {
  it('changes a company to Personal, with the others of that company, and back', async () => {
    const user = userEvent.setup();
    const { services, asked } = install(['Example Studio', 'Example Studio']);
    renderApp({ path: '/settings', services });
    expect(await within(await card()).findByText('Example Studio')).toBeTruthy();
    await user.click(within(await card()).getByRole('button', { name: 'Change' }));
    await user.click(within(await card()).getByRole('radio', { name: /^Personal/ }));
    await user.type(within(await card()).getByRole('textbox', { name: 'Your name (optional)' }), 'Ann Example');
    expect(within(await card()).getByRole('checkbox', { name: /Also the other receptionist/ })).toBeTruthy();
    await user.click(within(await card()).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(within(await card()).getByText('Personal: Ann Example')).toBeTruthy());
    expect(asked()[0]?.input).toEqual({ slug: 'desk-0', personal: true, name: 'Ann Example', together: true });

    await user.click(within(await card()).getByRole('button', { name: 'Change' }));
    await user.click(within(await card()).getByRole('radio', { name: 'A company' }));
    const save = within(await card()).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(within(await card()).getByRole('textbox', { name: 'Name of the company' }), 'Example Studio');
    await user.click(save);
    await waitFor(async () => expect(within(await card()).getByText('Example Studio')).toBeTruthy());
    expect(asked()[1]?.input).toEqual({ slug: 'desk-0', personal: false, name: 'Example Studio', together: true });
  });

  it('asks about no others where there are none', async () => {
    const user = userEvent.setup();
    const { services, asked } = install(['Example Studio', 'Example Garden']);
    renderApp({ path: '/settings', services });
    await user.click(await within(await card()).findByRole('button', { name: 'Change' }));
    expect(within(await card()).queryByRole('checkbox')).toBeNull();
    await user.click(within(await card()).getByRole('radio', { name: /^Personal/ }));
    await user.click(within(await card()).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(asked()[0]?.input).toEqual({ slug: 'desk-0', personal: true, name: '', together: false }),
    );
  });
});
