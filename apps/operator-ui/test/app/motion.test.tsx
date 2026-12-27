// The remaining motion (PANT-3618): a decided approval closes up and the list takes no press meanwhile, a loading
// line waits 150 ms so a quick answer draws none, a sheet goes back before it closes, a count pops only when it goes
// up, and with less motion asked nothing waits for an animation and nothing is marked to move.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PendingApprovalEntry } from '../../src/api/operations';
import { CLOSE_MS, DECIDED_MS } from '../../src/app/approvals';
import { HOLD_BACK_MS, useRise, wantsMotion } from '../../src/app/motion';
import { Loading } from '../../src/components/Loading';
import { ConfirmSheet } from '../../src/live/ConfirmSheet';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const realMatchMedia = window.matchMedia;

/** Says whether the person asked for less motion; `undefined` is a browser that cannot say. */
function motion(wanted: boolean) {
  window.matchMedia = ((query: string) =>
    ({
      matches: query === '(prefers-reduced-motion: no-preference)' ? wanted : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

describe('asking whether to move', () => {
  it('moves only when the browser says less motion was not asked for', () => {
    motion(true);
    expect(wantsMotion()).toBe(true);
    motion(false);
    expect(wantsMotion()).toBe(false);
    // @ts-expect-error a browser without matchMedia
    window.matchMedia = undefined;
    expect(wantsMotion()).toBe(false);
  });
});

describe('a loading list (P10)', () => {
  it('draws no loading line for an answer within 150 ms, and lines in the shape of rows after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container, unmount } = render(<Loading what="calls" shape="rows" />);
    // Said at once for a screen reader, drawn for nobody yet.
    expect(screen.getByRole('status').textContent).toContain('Loading calls');
    expect(container.querySelectorAll('.skeleton-line')).toHaveLength(0);
    await advance(HOLD_BACK_MS - 1);
    expect(container.querySelectorAll('.skeleton-line')).toHaveLength(0);
    // The answer came: the loading part goes and no line was ever drawn.
    unmount();
  });

  it('a slow answer gets rows: a round mark and two lines each', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container } = render(<Loading what="calls" shape="rows" lines={2} />);
    await advance(HOLD_BACK_MS);
    const rows = container.querySelectorAll('.skeleton-row');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelectorAll('.skeleton-dot')).toHaveLength(1);
      expect(row.querySelectorAll('.skeleton-line')).toHaveLength(2);
    }
  });

  it('plain lines wait the same 150 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container } = render(<Loading what="settings" />);
    expect(container.querySelectorAll('.skeleton-line')).toHaveLength(0);
    await advance(HOLD_BACK_MS);
    expect(container.querySelectorAll('.skeleton-line')).toHaveLength(3);
  });
});

describe('a decided approval leaves the list (P11)', () => {
  const NOW = Date.parse('2026-12-12T12:00:00Z');
  const entry = (id: string, minutes: number): PendingApprovalEntry => ({
    id,
    summary: `Change ${id}`,
    surface: 'api',
    expires_at: new Date(NOW + minutes * 60_000).toISOString(),
  });

  async function decideFirst() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    let waiting = [entry('apr-0001', 5), entry('apr-0002', 10)];
    const fake = createFakeClient({ ...defaultHandlers(), 'approvals.list': () => ({ approvals: waiting }) });
    const services = fakeServices({
      client: fake.client,
      person: {
        look: async () => ({ summary: 'Change', details: [], terminal_only: false }),
        approve: async (id) => {
          waiting = waiting.filter((one) => one.id !== id);
          return { data: {}, untrusted: {} };
        },
      },
    });
    renderApp({ path: '/approvals', services });
    await advance(0);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Approve: Change apr-0001' }));
    await advance(0);
    await advance(0);
  }

  const row = (id: string) => document.querySelector<HTMLElement>(`[data-approval-id="${id}"]`);

  it('closes up so the rows below move up, and no press lands on a row meanwhile', async () => {
    motion(true);
    await decideFirst();
    // "Approved" is read first; nothing moves yet.
    expect(row('apr-0001')?.classList.contains('leaving')).toBe(false);
    await advance(DECIDED_MS);
    const leaving = row('apr-0001') as HTMLElement;
    expect(leaving.classList.contains('leaving')).toBe(true);
    // Nothing in the leaving row takes a press, and the list says it takes none (the CSS turns pointer events off).
    expect(leaving.inert).toBe(true);
    expect(leaving.closest('.approvals')?.querySelector(':scope > .leaving')).toBe(leaving);
    // The row below is still there and untouched.
    expect(row('apr-0002')?.classList.contains('leaving')).toBe(false);
    expect(
      within(row('apr-0002') as HTMLElement).getByRole('button', { name: 'Approve: Change apr-0002' }),
    ).toBeTruthy();
    await advance(CLOSE_MS);
    expect(row('apr-0001')).toBeNull();
    expect(row('apr-0002')?.inert).toBe(false);
  });

  it('with less motion asked it simply goes, and nothing is marked to move', async () => {
    motion(false);
    await decideFirst();
    await advance(DECIDED_MS);
    expect(row('apr-0001')).toBeNull();
    expect(document.querySelector('.approval.leaving')).toBeNull();
  });
});

describe('a sheet goes back where it came from (P15)', () => {
  function sheet() {
    const onAnswer = vi.fn();
    render(
      <ConfirmSheet title="Take over?" detail="" text="Take over this call" action="Take over" onAnswer={onAnswer} />,
    );
    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    return { onAnswer, dialog };
  }

  it('plays its way back, takes no second press, then answers once', async () => {
    motion(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { onAnswer, dialog } = sheet();
    act(() => screen.getByRole('button', { name: 'Take over' }).click());
    expect(dialog.hasAttribute('data-leaving')).toBe(true);
    expect(dialog.inert).toBe(true);
    expect(onAnswer).not.toHaveBeenCalled();
    act(() => dialog.dispatchEvent(new Event('animationend')));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(true);
    // An end that is never reported does not answer again.
    await advance(1_000);
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('answers even when the end of the animation is never reported', async () => {
    motion(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { onAnswer } = sheet();
    act(() => screen.getByRole('button', { name: 'Cancel' }).click());
    expect(onAnswer).not.toHaveBeenCalled();
    await advance(400);
    expect(onAnswer).toHaveBeenCalledWith(false);
  });

  it('with less motion asked it answers at once and nothing is marked to move', () => {
    motion(false);
    const { onAnswer, dialog } = sheet();
    act(() => screen.getByRole('button', { name: 'Take over' }).click());
    expect(onAnswer).toHaveBeenCalledWith(true);
    expect(dialog.hasAttribute('data-leaving')).toBe(false);
  });
});

function Count({ count, ready }: { count: number; ready: boolean }) {
  return <output>{useRise(count, ready)}</output>;
}

describe('a count in the menu pops when it goes up (P18)', () => {
  it('not when it first arrives, not when it goes down, once per rise', () => {
    const { rerender } = render(<Count count={0} ready={false} />);
    const rises = () => screen.getByRole('status').textContent;
    rerender(<Count count={3} ready />);
    expect(rises()).toBe('0');
    rerender(<Count count={4} ready />);
    expect(rises()).toBe('1');
    rerender(<Count count={2} ready />);
    expect(rises()).toBe('1');
    rerender(<Count count={2} ready />);
    expect(rises()).toBe('1');
    rerender(<Count count={5} ready />);
    expect(rises()).toBe('2');
  });
});

describe('with less motion asked, nothing moves', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../src/styles/motion.css'), 'utf8');

  /** The rules outside every `@media (prefers-reduced-motion: no-preference)` block. */
  function outside(text: string): string {
    let rest = '';
    let at = 0;
    const opener = '@media (prefers-reduced-motion: no-preference) {';
    for (;;) {
      const start = text.indexOf(opener, at);
      if (start < 0) return rest + text.slice(at);
      rest += text.slice(at, start);
      let depth = 1;
      let i = start + opener.length;
      while (depth > 0 && i < text.length) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
        i++;
      }
      at = i;
    }
  }

  it('every animation, transition and smooth scroll in motion.css is inside the no-preference block', () => {
    const rest = outside(css).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rest).not.toMatch(/\banimation\s*:/);
    expect(rest).not.toMatch(/\btransition\s*:/);
    expect(rest).not.toMatch(/scroll-behavior\s*:/);
    expect(rest).not.toMatch(/view-transition-name\s*:/);
  });

  it('the new moments are all there', () => {
    for (const selector of [
      '.approval.leaving',
      '.confirm-sheet[data-leaving]',
      '.nav-sheet[data-leaving]',
      '.empty.arrives',
      '.first-slide[data-went="forward"]',
      '.first-slide[data-went="back"]',
      '.first-step[data-just-done] svg',
      '.new-lines',
      '.nav-badge.pop',
    ]) {
      expect(css, selector).toContain(selector);
    }
    // CLOSE_MS in the script and the close-up in the CSS last the same time.
    expect(css).toContain(`motion-close ${CLOSE_MS}ms`);
  });
});
