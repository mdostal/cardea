// PANT-3620: when the control somebody just used goes away, the focus goes to the heading of the nearest part that
// is still on the page, never to the top of the document.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { useKeptFocus } from '../../src/app/useKeptFocus';

function Page({ own = false }: { own?: boolean }) {
  useKeptFocus();
  const [asked, setAsked] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <main id="main">
      <h1>Home</h1>
      <section>
        <h2>Waiting for you</h2>
        {asked ? (
          <ul>
            <li>
              <button type="button" onClick={() => setAsked(false)}>
                Turn it down
              </button>
            </li>
          </ul>
        ) : (
          // biome-ignore lint/a11y/noAutofocus: a box that takes the focus itself is what is tested.
          <p>Nothing waits {own ? <input aria-label="Next" autoFocus /> : null}</p>
        )}
      </section>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setTimeout(() => setBusy(false), 60);
        }}
      >
        Check
      </button>
      <p>Bare page</p>
    </main>
  );
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 250));

it('goes to the heading of the part the button was in', async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole('button', { name: 'Turn it down' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Waiting for you' })));
});

it('leaves the focus where the page itself put it', async () => {
  render(<Page own />);
  await userEvent.click(screen.getByRole('button', { name: 'Turn it down' }));
  await settled();
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Next' }));
});

it('gives the focus back to a button that was only switched off while it worked', async () => {
  render(<Page />);
  const check = screen.getByRole('button', { name: 'Check' });
  await userEvent.click(check);
  // A browser takes the focus from a button that is switched off; jsdom has to be told.
  check.blur();
  await waitFor(() => expect(document.activeElement).toBe(check));
});

it('does nothing after a press on the bare page', async () => {
  render(<Page />);
  const button = screen.getByRole('button', { name: 'Turn it down' });
  button.focus();
  await userEvent.click(screen.getByText('Bare page'));
  button.remove();
  await settled();
  expect(document.activeElement).toBe(document.body);
});
