// S7.40 (s7-recording-playback): on the call page, playing a transcript line starts the recording at
// that line's time less the time from the start of the call to the start of the audio; the line
// playing is marked; a call kept as text only has no player and says "Transcript only".
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';
import type { CallRecord, Untrusted } from '../src/api/operations';
import { CallsScreen } from '../src/screens/Calls';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { callRecord, callRow, done, FORWARDED } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const ROW = callRow(7, FORWARDED, 20, 95);
const LINE_3_MS = 9_000;
const LINE_4_MS = 15_000;
const AT_MS = [500, 4_000, LINE_3_MS, LINE_4_MS];
const LEAD_MS = 1_500;

const AUDIO_CALL: CallRecord = {
  ...callRecord({ ...ROW, recording_mode: 'audio' }, 4),
  audio_recording_id: 'RE-0007',
  audio_lead_ms: LEAD_MS,
  transcript: AT_MS.map((at_ms, idx) => ({ idx, role: idx % 2 === 0 ? 'assistant' : 'party', at_ms })),
};

const UNTRUSTED: Untrusted = Object.fromEntries(
  AT_MS.map((_, i) => [`call.transcript[${i}].text`, { text: `Line ${i + 1}`, source: 'party', truncated: false }]),
);

let position = 0;
const play = vi.fn(async () => undefined);

beforeEach(() => {
  position = 0;
  play.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'get').mockImplementation(() => position);
  vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation((value: number) => {
    position = value;
  });
  URL.createObjectURL = vi.fn(() => 'blob:recording-0007');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => vi.restoreAllMocks());

function setup(call: CallRecord) {
  const fetched: string[] = [];
  const { client } = createFakeClient(
    { ...defaultHandlers(), 'calls.show': () => done({ call }, UNTRUSTED) },
    {
      recording: (slug, id) => {
        fetched.push(`${slug}/${id}`);
        return new Blob([new Uint8Array(8)], { type: 'audio/mpeg' });
      },
    },
  );
  renderScreen(
    <Route path="/calls/:id?">
      <CallsScreen />
    </Route>,
    { services: fakeServices({ client }), path: '/calls/c-0007' },
  );
  return { fetched };
}

describe('S7.40: play the recording from any transcript line', () => {
  it('playing line 3 starts at its time less the lead, and marks it', async () => {
    const { fetched } = setup(AUDIO_CALL);
    const transcript = await screen.findByRole('list', { name: 'Transcript' });
    const lines = within(transcript).getAllByRole('listitem');
    expect(lines).toHaveLength(4);
    expect(screen.queryByText('Transcript only')).toBeNull();

    // The audio is fetched on the first play only.
    expect(fetched).toEqual([]);
    await userEvent.click(within(lines[2] as HTMLElement).getByRole('button', { name: 'Play from 00:09' }));

    const player = await screen.findByLabelText('Call recording');
    expect(player.tagName).toBe('AUDIO');
    expect(player.getAttribute('src')).toBe('blob:recording-0007');
    expect(fetched).toHaveLength(1);
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(position).toBe((LINE_3_MS - LEAD_MS) / 1000);
    expect(lines[2]?.getAttribute('aria-current')).toBe('true');
    expect(lines.filter((li) => li.getAttribute('aria-current'))).toHaveLength(1);

    // The mark follows the audio.
    position = (LINE_4_MS - LEAD_MS) / 1000 + 0.2;
    fireEvent.timeUpdate(player);
    await waitFor(() => expect(lines[3]?.getAttribute('aria-current')).toBe('true'));
    expect(lines[2]?.getAttribute('aria-current')).toBeNull();

    // A second line seeks the same audio; the first line is before the audio started, so it starts at 0.
    await userEvent.click(within(lines[0] as HTMLElement).getByRole('button', { name: 'Play from 00:00' }));
    expect(position).toBe(0);
    expect(fetched).toHaveLength(1);
  });

  it('says since when there is no sound, and nothing of it when it went to the end (PANT-4250)', async () => {
    setup({ ...AUDIO_CALL, audio_end_ms: 65_000 });
    expect(
      await screen.findByText(/The sound stopped at 01:05\. What was said later is written down only\./),
    ).toBeTruthy();
  });

  it('a call kept as text only says "Transcript only" and has no player', async () => {
    const textOnly: CallRecord = { ...AUDIO_CALL, recording_mode: 'transcript_only', audio_recording_id: null };
    const { fetched } = setup(textOnly);
    const transcript = await screen.findByRole('list', { name: 'Transcript' });
    expect(screen.getByText('Transcript only')).toBeTruthy();
    expect(within(transcript).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Play recording' })).toBeNull();
    expect(screen.queryByLabelText('Call recording')).toBeNull();
    expect(fetched).toEqual([]);
  });
});
