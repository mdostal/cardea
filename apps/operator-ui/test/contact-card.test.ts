// M6.61: Given a card with markup in it, When the page shows it, Then it is shown as text.
import { render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { Untrusted } from '../src/api/operations';
import { SelectionProvider, ServicesProvider } from '../src/app/services';
import { ContactCardScreen } from '../src/screens/ContactCard';

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script><b>bold</b>';

describe('M6.61 contact card page', () => {
  it('renders card markup as inert text inside untrusted blocks', async () => {
    const untrusted: Untrusted = {
      'lines[0].name': { text: `<i>${HOSTILE}</i>`, source: 'summary', truncated: false },
      'lines[0].value': { text: HOSTILE, source: 'summary', truncated: false },
      'lines[0].by': { text: 'the caller', source: 'summary', truncated: false },
      'conversations[0].summary': { text: `Summary: ${HOSTILE}`, source: 'summary', truncated: false },
    };

    const services = {
      client: {
        call: async (name: string) => {
          if (name === 'contacts.card.show') {
            return {
              kind: 'done' as const,
              data: {
                receptionist: 'front-desk',
                contact_id: 'contact_123456',
                lines: [
                  {
                    id: 1,
                    kind: 'other' as const,
                    provenance: 'model' as const,
                    at: '2026-03-01T10:00:00Z',
                    calls: ['call-1'],
                    on: null,
                    done: null,
                    before: [],
                  },
                ],
                conversations: [
                  {
                    id: 'call-1',
                    started_at: '2026-03-01T09:55:00Z',
                    ended_at: '2026-03-01T10:00:00Z',
                  },
                ],
              },
              untrusted,
            };
          }
          return { kind: 'done' as const, data: {}, untrusted: {} };
        },
      },
      session: { current: async () => null, signOut: async () => undefined },
      person: {},
      openStream: () => ({ close: () => undefined }),
    };

    const { container } = render(
      createElement(
        ServicesProvider,
        { services } as never,
        createElement(
          SelectionProvider,
          { selection: { slug: 'front-desk', select: () => undefined } } as never,
          createElement(ContactCardScreen, { contactId: 'contact_123456' } as never),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelector('[data-testid="card-lines"]')).not.toBeNull();
    });

    // Nothing in the card text or conversation summary became HTML markup.
    expect(container.querySelectorAll('img, script, b, i, iframe').length).toBe(0);
    // The literal hostile text is rendered as text inside untrusted blocks.
    expect(container.textContent).toContain(HOSTILE);
    expect(container.textContent).toContain(`Summary: ${HOSTILE}`);
  });
});
