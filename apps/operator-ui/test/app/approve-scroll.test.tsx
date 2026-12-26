// PANT-3553: a long approval (a whole list of facts made public at once) scrolls in its own box, so the buttons
// and the talk below it stay in reach. Invented text only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ApproveHere } from '../../src/app/ApproveHere';
import { fakeServices, renderWithServices } from '../support/render';

const FACTS = Array.from({ length: 27 }, (_, i) => `---\nInvented fact ${i + 1}\nExample Studio opens at nine.`);

it('keeps a long approval in a box of its own, with the buttons below it', async () => {
  renderWithServices(
    <ApproveHere id="approval-long-list-0001" />,
    fakeServices({
      person: {
        look: async () => ({
          summary: `Make these 27 entries public on studio; a caller could hear, word for word:\n${FACTS.join('\n')}`,
          details: ['answer rules: answers from public FAQs, offers and info', 'level: basic to responding'],
          terminal_only: false,
        }),
        approve: async () => ({ data: {}, untrusted: {} }),
      },
    }),
  );
  const box = await screen.findByRole('region', { name: 'What you approve' });
  expect(box.className).toBe('approval-text');
  expect(box.tabIndex).toBe(0);
  expect(within(box).getByText(/Invented fact 27/)).toBeTruthy();
  expect(within(box).getByRole('list', { name: 'What changes' })).toBeTruthy();
  // The buttons are outside the box, so they never scroll away with the text.
  const approve = screen.getByRole('button', { name: 'Approve' });
  expect(box.contains(approve)).toBe(false);

  const css = readFileSync(resolve(__dirname, '../../src/styles/base.css'), 'utf8');
  const rule = /\.approval-text \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toMatch(/max-height:/);
  expect(rule).toMatch(/overflow-y: auto;/);
});
