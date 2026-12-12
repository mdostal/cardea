// A reconnect after `reset` resumes from the last `seq` held; the server may send some events again.
// The panel keeps one copy of each and misses none.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { openEventStream } from '../../src/api/events';
import { createMemorySession } from '../../src/api/session';
import { createFakeStreamServer } from '../support/fake-stream';
import { lineSeqs, renderPanel } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';
import { fakeServices } from '../support/render';

describe('UI.39 resume', () => {
  it('resume keeps one copy of each line', async () => {
    const firstPart = NO_FIT_MESSAGE.filter((event) => event.seq <= 6);
    const again = NO_FIT_MESSAGE.filter((event) => event.seq >= 4);
    const server = createFakeStreamServer([{ frames: [...firstPart, { reset: true }] }, { frames: again }]);
    const session = createMemorySession('tok_live');
    const services = fakeServices({ session });
    services.openStream = (options) => openEventStream({ ...options, auth: session, fetch: server.fetch, retryMs: 5 });

    renderPanel({ services });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Call outcome' })).not.toBeNull());

    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.headers['last-event-id']).toBe('6');
    const seqs = lineSeqs();
    expect(seqs).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});
