// PANT-3268: a meeting that failed for a cause Cardea knows says why, with its one-line fix, on the
// Meetings screen and on the live panel.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { push, renderPanel } from '../support/live';
import { clientOf, meeting, meetingState, meetingsServer } from '../support/meetings';
import { card, renderMeetings } from '../support/meetings-screen';
import { fakeServices } from '../support/render';

const KNOWN = {
  chrome_missing: [
    'Did not work: no Google Chrome was found',
    'Run cardea setup chrome, or put google-chrome-stable on the PATH of the shell that starts Cardea, then restart it.',
  ],
  no_display: [
    'Did not work: Chrome has no hidden display to draw on',
    'Set display to auto and install Xvfb or gamescope, then run cardea doctor.',
  ],
  profile_in_use: [
    "Did not work: the receptionist's Chrome profile is open in another window",
    "Close the other Chrome window open on the receptionist's profile, then try again.",
  ],
  no_voice: [
    'Did not work: the receptionist has no voice set',
    'Choose a voice for the receptionist: run cardea settings wizard front-desk tts.',
  ],
} as const;

describe('PANT-3268 a join that failed for a known cause', () => {
  it('says why on the Meetings screen, each with its fix', async () => {
    const server = meetingsServer([
      ...Object.keys(KNOWN).map((reason, i) =>
        meeting(`m-${reason}`, -10 * (i + 1), { state: 'failed', reason, platform: 'google_meet' }),
      ),
      meeting('m-other', -100, { state: 'failed', reason: 'provider_error', platform: 'google_meet' }),
    ]);
    await renderMeetings(server);
    for (const [reason, [why, fix]] of Object.entries(KNOWN)) {
      const text = card(`m-${reason}`).textContent ?? '';
      expect(text, reason).toContain(why);
      expect(card(`m-${reason}`).querySelector('[data-fix]')?.textContent, reason).toBe(fix);
    }
    // A cause Cardea does not know has its words and no fix.
    expect(card('m-other').textContent).toContain('Did not work: the joining service failed');
    expect(card('m-other').querySelector('[data-fix]')).toBeNull();
  });

  it('says why on the live panel, each with its fix', async () => {
    for (const [reason, [why, fix]] of Object.entries(KNOWN)) {
      const server = meetingsServer([meeting('m-1', -1, { state: 'joining', platform: 'google_meet' })]);
      const { services, unmount } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
      push(services, [meetingState('m-1', 'joining'), meetingState('m-1', 'failed', { reason })]);
      const bar = screen.getByRole('region', { name: 'Meeting' });
      await waitFor(() => expect(bar.textContent, reason).toContain(why));
      expect(bar.querySelector('[data-fix]')?.textContent, reason).toBe(fix);
      unmount();
    }
  });
});
