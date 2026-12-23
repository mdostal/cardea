// PANT-3358: the addresses in setup's own words are links, and nothing else in them is markup.
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { WithLinks } from '../../src/wizard/WithLinks';

it('makes https addresses links in a new tab, and keeps the rest as text', () => {
  const { container } = render(
    <WithLinks text="1. Open https://example.com/keys/?GET=/me&POST=/vps/*, then <b>copy</b> it. See http://example.com or javascript:alert(1)" />,
  );
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute('href')).toBe('https://example.com/keys/?GET=/me&POST=/vps/*');
  expect(links[0]?.getAttribute('target')).toBe('_blank');
  expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(links[0]?.textContent).toBe('example.com/keys/…');
  expect(container.querySelector('b')).toBeNull();
  expect(container.textContent).toContain('1. Open example.com/keys/…, then <b>copy</b> it.');
});
