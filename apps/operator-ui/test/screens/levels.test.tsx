import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Untrusted } from '../../src/api/operations';
import { Levels } from '../../src/screens/Levels';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

describe('Levels screen (PANT-2689)', () => {
  it('lists people waiting at each knowledge level with why, and filters by level', async () => {
    const calls: { name: string; input: unknown }[] = [];
    const { client } = createFakeClient({
      'contacts.levels.list': (input) => {
        calls.push({ name: 'contacts.levels.list', input });
        const allContacts = [
          {
            contact_id: 'ct_000000000000000000000001',
            level: 'public',
            handover_id: 'ho_00000000-0000-0000-0000-000000000001',
            handover_source: 'gigradar',
            handover_status: 'waiting' as const,
            updated_at: '2026-12-16T00:00:00Z',
          },
          {
            contact_id: 'ct_000000000000000000000002',
            level: 'role',
            handover_id: 'ho_00000000-0000-0000-0000-000000000002',
            handover_source: 'gigradar',
            handover_status: 'handed_back' as const,
            updated_at: '2026-12-16T00:05:00Z',
          },
        ];
        const filtered = input.level ? allContacts.filter((c) => c.level === input.level) : allContacts;
        const untrusted: Untrusted = {};
        filtered.forEach((c, idx) => {
          untrusted[`contacts[${idx}].person_name`] = {
            text: c.level === 'public' ? 'Alex Example' : 'Sam Screened',
            source: 'party',
            truncated: false,
          };
          untrusted[`contacts[${idx}].reason`] = {
            text: c.level === 'public' ? 'Handed over by gigradar' : 'Screened and approved',
            source: 'operator',
            truncated: false,
          };
        });
        return {
          kind: 'done',
          data: {
            levels: [
              { id: 'public', name: 'public', kind: 'sayable' as const, count: 1 },
              { id: 'role', name: 'role', kind: 'judgement' as const, count: 1 },
            ],
            contacts: filtered,
          },
          untrusted,
        };
      },
    });

    renderScreen(<Levels />, { services: fakeServices({ client }) });

    await waitFor(() => {
      expect(screen.getByText('Alex Example')).toBeTruthy();
      expect(screen.getByText('Sam Screened')).toBeTruthy();
    });
    expect(screen.getByText('Handed over by gigradar')).toBeTruthy();
    expect(screen.getByText('Screened and approved')).toBeTruthy();

    // Filter to `role` level.
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'role (1)' }));

    await waitFor(() => {
      expect(screen.queryByText('Alex Example')).toBeNull();
      expect(screen.getByText('Sam Screened')).toBeTruthy();
    });
    expect(calls.some((c) => (c.input as { level?: string }).level === 'role')).toBe(true);
  });
});
