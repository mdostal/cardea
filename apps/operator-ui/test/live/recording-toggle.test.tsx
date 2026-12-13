// UI.60: the recording line follows the events, and its controls are offered only where they can work.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { push } from '../support/live';
import { ALL_CONTROLS, CALL, recordingState, renderLiveCall, started, takeoverServer } from '../support/takeover';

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

  it('warns while the carrier has not confirmed a stop, and keeps saying who asked', async () => {
    const { server, services } = renderLiveCall({ events: [started(WITH_START)] });
    server.refuse('calls.recording.stop', 'carrier_unconfirmed');
    await userEvent.click(button('Stop recording') as HTMLElement);
    await confirm('Stop recording');
    push(services, [
      recordingState('recording', 'stopped', 'caller_request'),
      recordingState('stopped', 'stopped', 'carrier_unconfirmed'),
    ]);
    // Once, though the refusal and the event both say it.
    await waitFor(() => expect(region().getAllByText(/has not confirmed that the audio stopped/)).toHaveLength(1));
    expect(region().getByText('Recording: stopped by the caller')).toBeTruthy();
    push(services, [recordingState('stopped', 'stopped', 'carrier_confirmed')]);
    expect(region().queryByText(/has not confirmed/)).toBeNull();
    expect(state()).toBe('Recording: stopped by the caller');
    expect(button('Start recording')).toBeNull();
  });

  it('takes the start away when the caller asks after the operator stopped', () => {
    const { services } = renderLiveCall({ events: [started(WITH_START)] });
    push(services, [recordingState('recording', 'stopped', 'operator')]);
    expect(button('Start recording')).toBeTruthy();
    push(services, [recordingState('stopped', 'stopped', 'caller_request')]);
    expect(state()).toBe('Recording: stopped by the caller');
    expect(button('Start recording')).toBeNull();
    expect(screen.getByText('the caller asked not to be recorded')).toBeTruthy();
  });

  it('shows on the ended call when the carrier never confirmed the stop, and not when it confirmed', () => {
    const { services } = renderLiveCall({ events: [started(WITH_START)] });
    push(services, [
      recordingState('recording', 'stopped', 'caller_request'),
      recordingState('stopped', 'stopped', 'carrier_unconfirmed'),
      recordingState('stopped', 'stopped', 'carrier_never_confirmed'),
      { type: 'session.ended', data: { outcome: 'ended', endedBy: 'caller_hung_up', durationMs: 5000, turns: 1 } },
    ]);
    expect(document.querySelector('[data-recording-carrier="never_confirmed"]')?.textContent).toContain(
      'the carrier never confirmed that the audio recording stopped',
    );

    const confirmed = renderLiveCall({ events: [started(WITH_START)] });
    push(confirmed.services, [
      recordingState('recording', 'stopped', 'caller_request'),
      recordingState('stopped', 'stopped', 'carrier_unconfirmed'),
      recordingState('stopped', 'stopped', 'carrier_confirmed'),
      { type: 'session.ended', data: { outcome: 'ended', endedBy: 'caller_hung_up', durationMs: 5000, turns: 1 } },
    ]);
    expect(confirmed.container.querySelector('[data-recording-carrier="never_confirmed"]')).toBeNull();
  });
});
