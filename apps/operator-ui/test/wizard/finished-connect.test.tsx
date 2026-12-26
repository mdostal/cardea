// PANT-3459: on the finished page the first two things after the test talk are "Connect your calendar" and "Connect
// your phone", in the order used everywhere (PANT-3534); whatever else was left for later follows under "What you left
// for later".
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CONNECT_LABELS } from '../../src/screens/connect-next';
import { PHONE_PATH, reconfigurePath } from '../../src/screens/Settings';
import { TALK_BY_TYPING } from '../../src/screens/Talk';
import { Finished, leftForLater } from '../../src/wizard/Finished';
import { renderWithServices } from '../support/render';

const STEPS = [
  { title: 'The AI model', skipField: 'model.skip' },
  { title: 'Phone', skipField: 'phone.skip' },
  { title: 'Where it runs', skipField: 'where.skip' },
  { title: 'Calendar and other tools', skipField: 'integrations.skip' },
  { title: 'Name and greeting' },
];

it('talking first offers the calendar and the phone first, and leaves the rest for later', () => {
  expect(leftForLater(STEPS, { 'model.skip': false, 'talk.first': true })).toEqual({
    connect: ['integrations', 'phone'],
    later: ['Where it runs'],
  });
  // A section set up is neither; one skipped by its own question is offered the same way.
  expect(leftForLater(STEPS, { 'phone.skip': false, 'integrations.skip': true, 'where.skip': false })).toEqual({
    connect: ['integrations'],
    later: [],
  });
});

it('puts "Connect your calendar" and "Connect your phone" right after the call', async () => {
  renderWithServices(
    <Finished
      slug="studio"
      browserVoice={false}
      next={null}
      connect={['integrations', 'phone']}
      later={['Where it runs']}
    />,
  );
  const talk = await screen.findByRole('button', { name: TALK_BY_TYPING });
  const phone = screen.getByRole('link', { name: CONNECT_LABELS.phone });
  const calendar = screen.getByRole('link', { name: CONNECT_LABELS.integrations });
  expect(CONNECT_LABELS).toEqual({ phone: 'Connect your phone', integrations: 'Connect your calendar' });
  expect(phone.getAttribute('href')).toBe(PHONE_PATH);
  expect(calendar.getAttribute('href')).toBe(reconfigurePath('booking'));

  // In the page's order: the talk, the calendar, the phone, then what else was left for later.
  const links = [...document.querySelectorAll('a, button')];
  const at = (node: Element) => links.indexOf(node);
  expect(at(talk)).toBeLessThan(at(calendar));
  expect(at(calendar)).toBeLessThan(at(phone));
  const next = links.slice(at(talk) + 1).filter((node) => node.tagName === 'A');
  // "Customize" belongs to the call card itself (PANT-3532).
  expect(next.filter((link) => !link.closest('.call-card')).slice(0, 2)).toEqual([calendar, phone]);
  const later = screen.getByRole('list', { name: 'Left for later' });
  expect(later.textContent).toBe('Where it runs');
  expect(phone.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
