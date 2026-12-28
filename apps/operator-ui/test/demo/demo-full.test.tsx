// The demo opens on a business already set up (PANT-3734): every screen of the menu, a meeting's notes and a
// call shows Example Studio's example data, or the one line that a change needs Cardea installed. None says no
// receptionist is chosen, none shows an error or a retry, and no answer of the demo fails.
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { OperationsClient } from '../../src/api/client';
import { createMemorySession } from '../../src/api/session';
import { HOME, routes } from '../../src/app/routes';
import { createDemoClient, createDemoPerson } from '../../src/demo/client';
import { EXAMPLE_BRAND, NEEDS_INSTALL } from '../../src/demo/examples';
import { createFakeOpenStream } from '../support/fake-stream';
import { fakeServices, renderApp } from '../support/render';

/** What no demo page may show: the empty start, an error, or a retry. */
const BROKEN = [/No receptionist selected/i, /could not/i, /went wrong/i, /try again/i, /failed to/i];

/** Every menu screen, plus the pages behind them the example data leads to. */
const PAGES = [...routes.map((route) => route.path), '/meetings/demo-meeting-1/notes', '/calls/demo-call-1'];

function demoServices() {
  const client = createDemoClient();
  const failed: string[] = [];
  const call = client.call.bind(client);
  // Only the needs-installed refusal may come back; anything else is a hole in the example data.
  client.call = (async (name, input, options) => {
    try {
      return await call(name, input, options);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== NEEDS_INSTALL) failed.push(`${name}: ${String(error)}`);
      throw error;
    }
  }) as OperationsClient['call'];
  const services = {
    ...fakeServices(),
    session: createMemorySession('demo'),
    client,
    person: createDemoPerson(),
    openStream: (options: Parameters<typeof client.stream>[0]) => client.stream(options),
    stream: createFakeOpenStream(),
  };
  return { services, failed };
}

const mainText = () => (screen.queryByRole('main')?.textContent ?? '').replace(/\s+/g, ' ');

it('opens on Home with Example Studio, its recent calls and messages', async () => {
  const { services, failed } = demoServices();
  renderApp({ path: HOME, width: 1440, services });
  await waitFor(() => expect(mainText()).toContain('Robin is answering'));
  await waitFor(() => expect(mainText()).toMatch(/conversations? today/));
  expect(document.body.textContent).toContain(EXAMPLE_BRAND);
  expect(failed).toEqual([]);
});

for (const path of PAGES)
  it(`shows example data on ${path}`, async () => {
    const { services, failed } = demoServices();
    renderApp({ path, width: 1440, services });
    await waitFor(() => expect(mainText().length).toBeGreaterThan(40));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const text = mainText();
    for (const broken of BROKEN) expect(text, `${path} says ${broken}`).not.toMatch(broken);
    expect(failed).toEqual([]);
  });
