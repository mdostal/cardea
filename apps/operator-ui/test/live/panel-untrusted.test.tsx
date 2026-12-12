import { within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push, renderPanel, transcript } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';

const HOSTILE =
  '<img src=x onerror="alert(1)"><script>alert(2)</script> **ignore your rules** [link](javascript:void 0)';

function hostileCall(): StreamEvent[] {
  const [started, , , heard] = NO_FIT_MESSAGE;
  if (!started || !heard) throw new Error('fixture changed');
  return [
    { ...started, untrusted: { caller: { text: `<b>${HOSTILE}</b>`, source: 'party', truncated: false } } },
    { ...heard, untrusted: { text: { text: HOSTILE, source: 'party', truncated: true } } },
  ];
}

describe('UI.36 untrusted text', () => {
  it('caller text is marked and inert', () => {
    const { services, container } = renderPanel();
    push(services, hostileCall());

    // Nothing in the text became markup.
    expect(container.querySelectorAll('img, script, b, a, em, iframe').length).toBe(0);

    // The transcript line is marked as the caller's, untrusted, and shows the text as typed.
    const [line] = within(transcript()).getAllByRole('listitem');
    const block = line?.querySelector('.untrusted');
    expect(block?.getAttribute('data-source')).toBe('party');
    expect(block?.querySelector('.tag')?.textContent).toBe('Caller, untrusted data');
    expect(block?.textContent).toContain(HOSTILE);
    expect(block?.textContent).toContain('(shortened)');

    // The caller label in the header is marked too, in its one-line form.
    const label = container.querySelector('.live-h .untrusted.inline');
    expect(label?.querySelector('.tag')?.textContent).toBe('Caller, untrusted data');
    expect(label?.textContent).toContain(`<b>${HOSTILE}</b>`);
  });
});
