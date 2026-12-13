// UI.60: the recording line follows the events, and its controls are offered only where they can work.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { push } from '../support/live';
import {
  ALL_CONTROLS,
  CALL,
  ended,
  recordingState,
  renderLiveCall,
  started,
  takeoverServer,
} from '../support/takeover';

const WITH_START = [...ALL_CONTROLS, 'start_recording'];
const region = () => within(screen.getByRole('region', { name: 'Recording' }));
const state = () => region().getByRole('status').textContent;
const button = (name: string) => region().queryByRole('button', { name });

async function confirm(go: string) {
  const sheet = await screen.findByRole('alertdialog');
  const text = sheet.textContent ?? '';
  await userEvent.click(within(sheet).getByRole('button', { name: go }));
  return text;
}

describe('UI.60 the recording toggle', () => {
  it('toggle follows events and capability', async () => {
    const { server, services, ref } = renderLiveCall({ events: [started(WITH_START)] });
    expect(state()).toBe('Recording: on');
    expect(button('Start recording')).toBeNull();

    await userEvent.click(button('Stop recording') as HTMLElement);
    const asked = await confirm('Stop recording');
    expect(asked).toContain(`Stop recording live call ${CALL} of front-desk?`);
    await waitFor(() =>
      expect(server.ran).toEqual([
        { name: 'calls.recording.stop', input: { ...ref, confirm: expect.stringContaining('Stop recording') } },
      ]),
    );
    // Nothing changes on the page until the event says so.
    expect(state()).toBe('Recording: on');
    push(services, [recordingState('recording', 'stopped', 'operator')]);
    expect(state()).toBe('Recording: stopped by you');
    expect(button('Stop recording')).toBeNull();

    await userEvent.click(button('Start recording') as HTMLElement);
    expect(await confirm('Start recording')).toContain('The caller hears the recording announcement first.');
    await waitFor(() => expect(server.ran.at(-1)?.name).toBe('calls.recording.start'));
    push(services, [recordingState('stopped', 'recording', 'operator')]);
    expect(state()).toBe('Recording: on');

    // After the caller asked to stop there is no way back on this call.
    push(services, [recordingState('recording', 'stopped', 'caller_request')]);
    expect(state()).toBe('Recording: stopped by the caller');
    expect(region().queryAllByRole('button')).toEqual([]);
  });

  it('a call that cannot record audio offers no start', () => {
    renderLiveCall({ events: [started(ALL_CONTROLS, 'screen', 'transcript_only')] });
    expect(state()).toBe('Recording: transcript only');
    expect(button('Start recording')).toBeNull();
    expect(button('Stop recording')).toBeTruthy();
  });

  it('a transcript-only call can get audio, and a carrier that did not start is said', () => {
    const { services } = renderLiveCall({ events: [started(WITH_START, 'screen', 'transcript_only')] });
    expect(button('Start recording')).toBeTruthy();
    push(services, [recordingState('transcript_only', 'recording', 'operator')]);
    expect(state()).toBe('Recording: on');
    push(services, [recordingState('recording', 'transcript_only', 'carrier_failed')]);
    expect(state()).toBe('Recording: transcript only, the carrier did not start the audio');
    expect(button('Start recording')).toBeTruthy();
  });

  it('says why a start was refused, and cancelling runs nothing', async () => {
    const server = takeoverServer();
    renderLiveCall({ server, events: [started(WITH_START, 'screen', 'transcript_only')] });
    await userEvent.click(button('Start recording') as HTMLElement);
    await confirm('Cancel');
    expect(server.ran).toEqual([]);
    server.refuse('calls.recording.start', 'stopped_by_caller');
    await userEvent.click(button('Start recording') as HTMLElement);
    await confirm('Start recording');
    await waitFor(() => expect(region().getByText(/The caller asked not to be recorded/)).toBeTruthy());
  });

  it('a stop the carrier did not confirm is a warning to the operator until it confirms (PANT-2399)', () => {
    const { services } = renderLiveCall({ events: [started(WITH_START)] });
    const warning = () => document.querySelector('[data-recording-carrier]')?.textContent ?? null;
    push(services, [recordingState('recording', 'stopped', 'caller_request', 'unconfirmed')]);
    expect(region().getAllByRole('status')[0]?.textContent).toBe('Recording: stopped by the caller');
    expect(warning()).toBe('The carrier has not confirmed that the audio recording stopped. Cardea is trying again.');
    expect(screen.getByText('the carrier did not confirm the audio stopped, trying again')).toBeTruthy();
    // One stopped line, not two, for the stop that came with the carrier's report.
    expect(screen.getAllByText('recording stopped, lines from here are not stored')).toHaveLength(1);

    push(services, [recordingState('stopped', 'stopped', 'caller_request', 'confirmed')]);
    expect(warning()).toBeNull();
    expect(state()).toBe('Recording: stopped by the caller');
    expect(screen.getByText('the carrier confirmed the audio stopped')).toBeTruthy();
    expect(screen.getAllByText('recording stopped, lines from here are not stored')).toHaveLength(1);
  });

  it('a stop the carrier never confirmed stays a warning after the call ended (PANT-2399)', () => {
    const { services } = renderLiveCall({ events: [started(WITH_START)] });
    push(services, [
      recordingState('recording', 'stopped', 'operator', 'unconfirmed'),
      recordingState('stopped', 'stopped', 'operator', 'never_confirmed'),
      ended(),
    ]);
    expect(document.querySelector('[data-recording-carrier="never_confirmed"]')?.textContent).toContain(
      'the carrier never confirmed the audio stopped',
    );
    expect(screen.getByText('the carrier never confirmed the audio stopped')).toBeTruthy();
  });
});
