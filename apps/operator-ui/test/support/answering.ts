// Whether receptionists answer people, for the phone screens: `settings.show` says it, switching it on waits for an
// approval, and only the approval changes it.
import type { PersonClient } from '../../src/api/person';
import { ANSWERING } from '../../src/app/connections';
import type { createFakeClient } from './fake-client';

type Handlers = Parameters<typeof createFakeClient>[0];

export function answering(offAtFirst: string[] = []) {
  const off = new Set(offAtFirst);
  const sent: unknown[] = [];
  let asked = '';
  const handlers: Handlers = {
    'settings.show': ({ slug }) => ({
      receptionist: slug,
      revision: 1,
      settings: [{ setting: ANSWERING, value: !off.has(slug) }],
      adapters: [],
    }),
    'settings.set': (input) => {
      sent.push(input);
      asked = input.slug;
      return {
        kind: 'pending_approval',
        approval: { id: 'apr-1', summary: 'Switch answering on', expires_at: '2099-01-01T00:00:00.000Z' },
        untrusted: {},
      };
    },
  };
  const person: Partial<PersonClient> = {
    approve: async () => {
      off.delete(asked);
      return { data: {}, untrusted: {} };
    },
  };
  return { handlers, person, sent };
}
