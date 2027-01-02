// PANT-2886: on a server the phone page asks for the public address first: named, approved in place, its DNS record
// shown, checked again. After a move, Where it runs names the keys to paste, and the way in.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { PublicAddressView, WhereShown } from '../../src/api/operations';
import { CONNECT_PHONE, FREE_ADDRESS, PhoneLine } from '../../src/screens/PhoneLine';
import { ADDRESS_LABEL, CHECK_ADDRESS, USE_FIXED, USE_NAME } from '../../src/screens/PublicAddress';
import { WhereItRuns } from '../../src/screens/WhereItRuns';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok, pending } from '../support/wizard';

const NONE: PublicAddressView = {
  url: null,
  wanted: null,
  state: 'none',
  records: [],
  found: [],
  certificates: true,
  lines: ['No public address yet, so no call can arrive.'],
};
const ASKED: PublicAddressView = {
  ...NONE,
  wanted: 'https://calls.example.org',
  state: 'dns_missing',
  records: [{ type: 'A', name: 'calls.example.org', value: '192.0.2.10' }],
  lines: ['calls.example.org has no DNS record yet.'],
};

it('asks for the address before the number, shows the record, and goes on once it answers', async () => {
  const user = userEvent.setup();
  const { client, seen } = clientOver({
    'public_address.show': () => ok(NONE),
    'public_address.set': () => pending('ap-0009'),
    'public_address.check': () =>
      ok({ ...ASKED, url: ASKED.wanted, wanted: null, state: 'answers', lines: ['It answers.'] }),
  });
  const services = fakeServices({ client, person: { approve: async () => ({ data: ASKED, untrusted: {} }) } });
  renderScreen(<PhoneLine slug={SLUG} />, { services });
  await user.type(await screen.findByRole('textbox', { name: ADDRESS_LABEL }), 'calls.example.org');
  expect(screen.queryByRole('button', { name: CONNECT_PHONE })).toBeNull();
  await user.click(screen.getByRole('button', { name: USE_NAME }));
  await user.click(await screen.findByRole('button', { name: /^Approve/ }));
  expect((await screen.findByRole('table')).textContent).toContain('Acalls.example.org192.0.2.10');
  await user.click(screen.getByRole('button', { name: CHECK_ADDRESS }));
  expect(await screen.findByRole('button', { name: CONNECT_PHONE })).toBeTruthy();
  expect(seen.find((one) => one.name === 'public_address.set')?.body).toEqual({ address: 'calls.example.org' });
});

it('goes on without a name on request, and never asks on a computer', async () => {
  const user = userEvent.setup();
  const server = clientOver({ 'public_address.show': () => ok(NONE) });
  const first = renderScreen(<PhoneLine slug={SLUG} />, { services: fakeServices({ client: server.client }) });
  await user.click(await screen.findByRole('button', { name: FREE_ADDRESS }));
  expect(await screen.findByRole('button', { name: CONNECT_PHONE })).toBeTruthy();
  first.unmount();
  const laptop = clientOver({ 'public_address.show': () => ok({ ...NONE, certificates: false }) });
  renderScreen(<PhoneLine slug={SLUG} />, { services: fakeServices({ client: laptop.client }) });
  expect(await screen.findByRole('button', { name: CONNECT_PHONE })).toBeTruthy();
});

it('takes the free fixed address with no domain, through the link Tailscale asks for (PANT-4118)', async () => {
  const user = userEvent.setup();
  const waiting: PublicAddressView = {
    ...NONE,
    state: 'open_link',
    link: 'https://login.example/one',
    lines: ['Sign this computer in to Tailscale (free) at the link, then check again.'],
  };
  const { client } = clientOver({
    'public_address.show': () => ok(NONE),
    'public_address.fixed': () => pending('ap-0011'),
    'public_address.check': () =>
      ok({ ...NONE, url: 'https://desk.example', state: 'answers', lines: ['It answers.'] }),
  });
  const services = fakeServices({ client, person: { approve: async () => ({ data: waiting, untrusted: {} }) } });
  renderScreen(<PhoneLine slug={SLUG} />, { services });
  await user.click(await screen.findByRole('button', { name: USE_FIXED }));
  await user.click(await screen.findByRole('button', { name: /^Approve/ }));
  expect((await screen.findByRole('link', { name: 'Open Tailscale' })).getAttribute('href')).toBe(waiting.link);
  await user.click(screen.getByRole('button', { name: CHECK_ADDRESS }));
  expect(await screen.findByRole('button', { name: CONNECT_PHONE })).toBeTruthy();
});

it('names the keys to paste again, the numbers left alone and the tunnel', async () => {
  const shown: WhereShown = {
    place: 'this machine',
    service: null,
    moved: null,
    held: [SLUG],
    keys: [
      { receptionist: SLUG, adapter: 'numbers.example', name: 'AUTH_TOKEN' },
      { receptionist: '_install', adapter: 'google.install', name: 'REFRESH_TOKEN' },
    ],
    server: { tunnel: 'ssh -N -L 18752:127.0.0.1:8752 root@192.0.2.10', open: 'http://127.0.0.1:18752/' },
  };
  const { client } = clientOver({ 'where.show': () => ok(shown), 'public_address.show': () => ok(NONE) });
  renderScreen(<WhereItRuns slug={SLUG} />, { services: fakeServices({ client }) });
  expect((await screen.findByRole('list', { name: 'Keys to paste again' })).textContent).toContain('AUTH_TOKEN');
  expect(screen.getByText(/^Every receptionist/)).toBeTruthy();
  expect(screen.getByText(/leaves the phone numbers of/)).toBeTruthy();
  expect(screen.getByText('ssh -N -L 18752:127.0.0.1:8752 root@192.0.2.10')).toBeTruthy();
});
