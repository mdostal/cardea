// S23.37 (s23-setting-and-approval, PANT-3499, D110): Settings, Improve for others. The help is shown before switching
// on; switching on waits for Approve here; each waiting share is shown in a monospaced block under the line of section
// 4.2 with its own Approve (which sends that share's id and hash) and Drop; there is no approve-all. Invented slugs,
// ids and lessons only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ShareRow } from '../../src/api/operations';
import { ImproveForOthers } from '../../src/share/ImproveForOthers';
import { fakeServices, renderWithServices } from '../support/render';
import { clientOver, needsConfirm, ok, pending, type Reply } from '../support/wizard';

const NOTICE =
  'This text will be public on GitHub under your own account. It holds no name, number or words from your calls; Cardea checked it against everything this install keeps.';
const HELP = [
  'Improve for others lets this install share what its scored calls taught, so Cardea gets better for everybody.',
  'Cardea sends nothing itself. Nothing leaves until you read a share, approve it, and file it yourself from your own browser.',
];
const DROP = 'Drop share 00000000000000b1: its file is deleted and its lessons are not prepared again.';
const OFF = 'Switch improve for others off: every share not approved is deleted.';

const fileOf = (id: string, text: string) =>
  `format: cardea-lesson/1\nshare_id: ${id}\nlessons:\n  - kind: style_note\n    text: ${text}\n`;

const share = (id: string, hash: string, text: string): ShareRow => ({
  id,
  receptionist: 'studio',
  state: 'waiting',
  kinds: ['style_note'],
  hash,
  created_at: '2026-12-25T10:00:00.000Z',
  decided_at: null,
  file: fileOf(id, text),
});

function stand(opts: { on?: boolean; shares?: ShareRow[]; list?: () => Reply } = {}) {
  let on = opts.on ?? false;
  let shares = opts.shares ?? [];
  const asked: Record<string, string> = {};
  const { client, seen } = clientOver({
    'share.list': opts.list ?? (() => ok({ on, notice: NOTICE, help: HELP, shares, next: '' })),
    'share.set': (body) => {
      if (body.on === true) return pending('approval-share-on');
      if (body.confirm !== OFF) return needsConfirm(OFF);
      on = false;
      const deleted = shares.filter((s) => s.state !== 'approved').length;
      shares = shares.filter((s) => s.state === 'approved');
      return ok({ on, changed: true, deleted, next: '' });
    },
    'share.approve': (body) => {
      const id = `approval-${body.id as string}`;
      asked[id] = body.id as string;
      return pending(id);
    },
    'share.drop': (body) => {
      if (body.confirm !== DROP) return needsConfirm(DROP);
      shares = shares.filter((s) => s.id !== body.id);
      return ok({ id: body.id, state: 'dropped', next: '' });
    },
  });
  const services = fakeServices({
    client,
    person: {
      look: async (id) => ({ summary: `Change ${id}.`, details: [], terminal_only: false }),
      approve: async (id) => {
        if (id === 'approval-share-on') on = true;
        const sid = asked[id];
        if (sid !== undefined) shares = shares.map((s) => (s.id === sid ? { ...s, state: 'approved' } : s));
        return { data: {}, untrusted: {} };
      },
    },
  });
  const rendered = renderWithServices(<ImproveForOthers slug="studio" />, services);
  return { seen, ...rendered, now: () => ({ on, shares }) };
}

describe('S23.37 Settings, Improve for others', () => {
  it('shows the help before switching on, and switching on waits for Approve here', async () => {
    const user = userEvent.setup();
    const { seen, now } = stand();
    expect(await screen.findByRole('heading', { name: 'Improve for others' })).toBeTruthy();
    const help = screen.getByRole('list', { name: 'What improve for others does' });
    for (const line of HELP) expect(within(help).getByText(line)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Switch on' }));
    expect(seen.find((r) => r.name === 'share.set')?.body).toEqual({ on: true });
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(now().on).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Approve: improve for others' }));
    expect(await screen.findByText('Improve for others is on.')).toBeTruthy();
    expect(now().on).toBe(true);
    expect(await screen.findByRole('button', { name: 'Prepare shares' })).toBeTruthy();
  });

  it('shows each waiting share in a monospaced block under the line, with its own Approve sending its id and hash', async () => {
    const user = userEvent.setup();
    const one = share('00000000000000b1', 'a'.repeat(64), 'Keep it short, then wait quietly.');
    const two = share('00000000000000b2', 'c'.repeat(64), 'Ask one clear question at a time.');
    const { seen, container, now } = stand({ on: true, shares: [one, two] });

    await screen.findByRole('button', { name: 'Approve share 00000000000000b1' });
    const block = container.querySelector('[data-file="00000000000000b1"]') as HTMLElement;
    expect(block.tagName).toBe('PRE');
    expect(block.className).toContain('mono');
    expect(block.textContent).toBe(one.file);
    const item = container.querySelector('[data-share="00000000000000b1"]') as HTMLElement;
    const parts = [...item.children].map((el) => el.tagName);
    expect(parts.indexOf('P')).toBeLessThan(parts.indexOf('PRE'));
    expect(within(item).getByText(NOTICE)).toBeTruthy();
    expect(within(item).getByText('a'.repeat(64))).toBeTruthy();

    // No approve-all: one Approve per waiting share, nothing else that approves.
    const approves = screen.getAllByRole('button', { name: /^Approve/ });
    expect(approves.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Approve share 00000000000000b1',
      'Approve share 00000000000000b2',
    ]);
    expect(screen.queryByRole('button', { name: /all/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Approve share 00000000000000b1' }));
    expect(seen.filter((r) => r.name === 'share.approve').map((r) => r.body)).toEqual([
      { id: '00000000000000b1', hash: 'a'.repeat(64) },
    ]);
    expect(now().shares.map((s) => s.state)).toEqual(['waiting', 'waiting']);
    await user.click(await screen.findByRole('button', { name: 'Approve: share 00000000000000b1' }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Approved shares' })).toBeTruthy());
    expect(now().shares.map((s) => s.state)).toEqual(['approved', 'waiting']);
    expect(screen.getByRole('button', { name: 'Approve share 00000000000000b2' })).toBeTruthy();
  });

  it('Drop asks for its confirmation and deletes only that share; switching off is confirmed too', async () => {
    const user = userEvent.setup();
    const one = share('00000000000000b1', 'a'.repeat(64), 'Keep it short, then wait quietly.');
    const two = share('00000000000000b2', 'c'.repeat(64), 'Ask one clear question at a time.');
    const { container, now } = stand({ on: true, shares: [one, two] });

    await user.click(await screen.findByRole('button', { name: 'Drop share 00000000000000b1' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Confirm' });
    expect(within(dialog).getByText(DROP)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(container.querySelector('[data-file="00000000000000b1"]')).toBeNull());
    expect(now().shares.map((s) => s.id)).toEqual(['00000000000000b2']);

    await user.click(screen.getByRole('button', { name: 'Switch off' }));
    const off = await screen.findByRole('alertdialog', { name: 'Confirm' });
    await user.click(within(off).getByRole('button', { name: /confirm/i }));
    expect(await screen.findByText(/Switched off\. 1 share\(s\) not approved were deleted\./)).toBeTruthy();
    expect(now().on).toBe(false);
    expect(await screen.findByRole('button', { name: 'Switch on' })).toBeTruthy();
  });

  it('a session limited to some receptionists does not see the card', async () => {
    const { container } = stand({
      list: () => ({ status: 403, body: { error: { code: 'forbidden', message: 'forbidden' } } }),
    });
    await waitFor(() => expect(container.querySelector('.improve-for-others')).toBeNull());
    expect(screen.queryByText('Could not read improve for others.')).toBeNull();
  });
});
