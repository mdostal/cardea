import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { parseFrame } from '../../src/api/events';
import { lineTexts, push, renderPanel } from '../support/live';
import { asSession, FIT_FORWARD, NO_FIT_MESSAGE } from '../support/recorded';

const live = (events: typeof NO_FIT_MESSAGE) => events.filter((event) => event.type !== 'session.ended');

describe('UI.40 sessions', () => {
  it('two sessions', async () => {
    const { services } = renderPanel();
    const first = live(NO_FIT_MESSAGE).filter((event) => event.seq <= 9);
    const second = asSession(
      live(FIT_FORWARD).filter((event) => event.seq <= 8),
      'stub-2',
      100,
      60_000,
    );
    push(services, first);
    push(services, second);

    // The newest call is shown; the switcher names calls by id and start time only.
    const switcher = screen.getByRole('combobox', { name: 'Live call' }) as HTMLSelectElement;
    expect(switcher.value).toBe('stub-2');
    const options = within(switcher).getAllByRole('option');
    expect(options.map((option) => option.getAttribute('value'))).toEqual(['stub-1', 'stub-2']);
    for (const option of options) expect(option.textContent).not.toMatch(/Sam|Alex/);
    expect(lineTexts().at(-1)).toBe('CardeaThank you, I will put you through now.');

    await userEvent.selectOptions(switcher, 'stub-1');
    expect(lineTexts().at(-1)).toBe('CardeaGot it, I will pass your message on. Goodbye.');

    // The chosen call ends while the other is still live: the panel moves to the live one.
    push(
      services,
      NO_FIT_MESSAGE.filter((event) => event.seq >= 10),
    );
    expect(screen.queryByRole('combobox', { name: 'Live call' })).toBeNull();
    expect(lineTexts().at(-1)).toBe('CardeaThank you, I will put you through now.');

    // A new call arriving after the others ended replaces the outcome card.
    push(
      services,
      asSession(FIT_FORWARD, 'stub-2', 100, 60_000).filter((event) => event.seq > 108),
    );
    expect(screen.getByRole('region', { name: 'Call outcome' }).textContent).toContain('Forwarded');
    push(services, asSession(live(NO_FIT_MESSAGE).slice(0, 1), 'stub-3', 200, 120_000));
    expect(screen.queryByRole('region', { name: 'Call outcome' })).toBeNull();
    expect(document.querySelector('.live')?.getAttribute('data-session')).toBe('stub-3');
  }, 20_000);

  it('unstored lines are tagged', () => {
    const [started, , , heard, spoken] = NO_FIT_MESSAGE;
    if (!started || !heard || !spoken) throw new Error('fixture changed');
    const { services } = renderPanel();
    // `stored` arrives on the frame, as the stream sends it.
    const unstored = parseFrame(
      '12',
      'turn.heard',
      JSON.stringify({
        ...heard,
        untrusted: { text: { text: 'Off the record now.', source: 'party' } },
        stored: false,
      }),
    );
    if (!unstored) throw new Error('frame did not parse');
    expect(unstored.stored).toBe(false);
    push(services, [
      { ...started, data: { ...started.data, controls: ['stop_recording'] } },
      heard,
      spoken,
      {
        ...started,
        seq: 11,
        type: 'recording.state',
        data: { from: 'recording', to: 'stopped', reason: 'caller_request' },
        untrusted: {},
      },
      unstored,
      { ...spoken, seq: 13, stored: false },
    ]);

    const items = within(screen.getByRole('log')).getAllByRole('listitem');
    const tagged = items.filter((item) => item.querySelector('.not-stored'));
    expect(tagged.map((item) => item.dataset.seq)).toEqual(['12', '13']);
    for (const item of tagged) expect(item.querySelector('.not-stored')?.textContent).toBe('not stored');
    expect(lineTexts()).toContain('recording stopped, lines from here are not stored');
    expect(document.querySelector('.recording-state')?.textContent).toBe('Recording: stopped by the caller');
  });
});
