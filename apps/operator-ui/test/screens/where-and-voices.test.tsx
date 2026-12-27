// PANT-3529: Settings, "Where it runs" and "How it runs". The buttons call the operations the browser may use;
// a move, an update or a backup only asks, and the approval is given at the terminal.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { IN_USE, PLANNED, TIME_MODEL, VoicesAndModels } from '../../src/screens/VoicesAndModels';
import { ASK_MOVE, START_AT_BOOT, WHERE_TITLE, WhereItRuns } from '../../src/screens/WhereItRuns';
import { WAITING } from '../../src/wizard/Review';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok, pending } from '../support/wizard';

const STANDING = { moved: null, held: [], keys: [], server: null };
const NO_ADDRESS = {
  url: null,
  wanted: null,
  state: 'none',
  records: [],
  found: [],
  certificates: false,
  lines: ['No public address yet, so no call can arrive.'],
};
const RUNNING = { kind: 'systemd', installed: true, enabled: true, active: true, starts_at_boot: true };

describe('Where it runs', () => {
  it('starts Cardea at boot and asks to move it, waiting for the terminal', async () => {
    const user = userEvent.setup();
    let service: typeof RUNNING | null = null;
    const { client, seen } = clientOver({
      'where.show': () => ok({ place: 'this machine', service, ...STANDING }),
      'public_address.show': () => ok(NO_ADDRESS),
      'where.service.install': () => {
        service = RUNNING;
        return ok({ service: RUNNING, lines: ['Installed.'], next: 'cardea where show' });
      },
      'where.move': () => pending('ap-0007'),
    });
    renderScreen(<WhereItRuns slug={SLUG} />, { services: fakeServices({ client }) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(WHERE_TITLE);
    await screen.findByText('Cardea runs only while it is started by hand.');

    await user.click(screen.getByRole('button', { name: START_AT_BOOT }));
    await screen.findByText('It runs as a systemd service and starts at boot.');
    expect(seen.find((one) => one.name === 'where.service.install')?.body).toEqual({ kind: 'systemd' });

    await user.type(screen.getByRole('textbox', { name: 'SSH host' }), 'you@server.example.org');
    await user.click(screen.getByRole('button', { name: ASK_MOVE }));
    await screen.findByText(`cardea approve ap-0007`);
    expect(screen.getByText(new RegExp(WAITING))).toBeTruthy();
    expect(seen.find((one) => one.name === 'where.move')?.body).toEqual({
      slug: SLUG,
      host: 'you@server.example.org',
    });
    // Renting and releasing are commands only.
    expect(seen.some((one) => one.name === 'host.rent' || one.name === 'host.release')).toBe(false);
  });
});

describe('How it runs', () => {
  it('marks the choice in use, times a local model and offers a sample', async () => {
    const user = userEvent.setup();
    const { client, seen } = clientOver({
      'settings.show': () =>
        ok({
          receptionist: SLUG,
          revision: 1,
          knowledge_entries: [],
          settings: [],
          adapters: [{ capability: 'llm', adapter: 'llm.openai-compatible', settings: '{}' }],
        }),
      'where.model.check': () =>
        ok({
          receptionist: SLUG,
          adapter: 'llm.openai-compatible',
          result: 'ok',
          latency_ms: 400,
          limit_ms: 1500,
          lines: ['It answered in 400 ms.'],
        }),
      'character.voices': () => ok({ provider: null, voices: [], providers: [] }),
    });
    const { container } = renderScreen(<VoicesAndModels slug={SLUG} />, { services: fakeServices({ client }) });
    const model = await screen.findByRole('rowheader', { name: /A model on your own computer/ });
    await waitFor(() => expect(model.textContent).toContain(IN_USE));
    // Who runs the call: Cardea does; the others are named as planned (PANT-3629).
    expect(screen.getByRole('rowheader', { name: /^Cardea/ }).textContent).toContain(IN_USE);
    expect(screen.getAllByText(PLANNED)).toHaveLength(3);
    expect(screen.getByRole('rowheader', { name: /A model on your own computer/ }).textContent).toContain(IN_USE);
    // Every choice says what it costs and who hears it.
    expect(container.querySelectorAll('td[data-label]').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: TIME_MODEL }));
    await screen.findByText('It answered in 400 ms.');
    expect(seen.find((one) => one.name === 'where.model.check')?.body).toEqual({ slug: SLUG });
    expect(screen.getByRole('region', { name: 'Hear a voice before switching' })).toBeTruthy();
    await waitFor(() => expect(seen.some((one) => one.name === 'character.voices')).toBe(true));
  });
});
