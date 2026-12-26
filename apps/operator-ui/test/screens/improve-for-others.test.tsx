// S23.37 (s23-setting-and-approval, PANT-3499, D110): Settings, Improve for others. The help is shown before switching
// on; switching on waits for Approve here; each waiting share is shown in a monospaced block under the line of section
// 4.2 with its own Approve (which sends that share's id and hash) and Drop; there is no approve-all. Invented slugs,
// ids and lessons only. S23.44 (s23-export, PANT-3500): the repository address waits for Approve here, and each approved
// share has its own Export, which shows the issue link (a new tab, no opener) and a download of the exact bytes.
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

const REPO = 'example-org/lessons';
const linkOf = (file: string) =>
  `https://github.com/${REPO}/issues/new?template=lesson.yml&labels=lesson&title=Lesson&lesson=${encodeURIComponent(file)}`;

function stand(opts: { on?: boolean; shares?: ShareRow[]; repository?: string | null; list?: () => Reply } = {}) {
  let on = opts.on ?? false;
  let shares = opts.shares ?? [];
  let repository = opts.repository ?? null;
  const asked: Record<string, string> = {};
  const { client, seen } = clientOver({
    'share.list': opts.list ?? (() => ok({ on, repository, notice: NOTICE, help: HELP, shares, next: '' })),
    'share.repository': (body) => {
      if (body.clear === true) {
        repository = null;
        return ok({ repository, changed: true, next: '' });
      }
      asked['approval-repository'] = body.repository as string;
      return pending('approval-repository');
    },
    'share.export': (body) => {
      const found = shares.find((s) => s.id === body.id) as ShareRow;
      return ok({
        id: found.id,
        path: `/data/cardea/exports/lesson-${found.id}.yaml`,
        file: found.file,
        hash: found.hash,
        links: repository === null ? [] : [linkOf(found.file as string)],
        next: repository === null ? 'Set the repository address first: cardea share repository <owner/name>.' : '',
      });
    },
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
        if (id === 'approval-repository') repository = asked[id] ?? null;
        const sid = asked[id];
        if (sid !== undefined && id !== 'approval-repository')
          shares = shares.map((s) => (s.id === sid ? { ...s, state: 'approved' } : s));
        return { data: {}, untrusted: {} };
      },
    },
  });
  const rendered = renderWithServices(<ImproveForOthers slug="studio" />, services);
  return { seen, ...rendered, now: () => ({ on, shares, repository }) };
}

describe('S23.37 Settings, Improve for others', () => {
  it('shows the help before switching on, and switching on waits for Approve here', async () => {
    const user = userEvent.setup();
    const { seen, now } = stand();
    expect(await screen.findByRole('heading', { name: 'Share what your receptionist learned' })).toBeTruthy();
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

const approvedShare = (id: string, hash: string, text: string): ShareRow => ({
  ...share(id, hash, text),
  state: 'approved',
  decided_at: '2026-12-25T11:00:00.000Z',
});

describe('S23.44 Settings, Improve for others: export', () => {
  it('the repository address waits for Approve here, and clearing it takes effect at once', async () => {
    const user = userEvent.setup();
    const { seen, now } = stand({ on: true });
    expect(
      await screen.findByText('No repository address yet: Export writes the file and makes no link.'),
    ).toBeTruthy();
    await user.type(screen.getByLabelText('Repository address'), REPO);
    await user.click(screen.getByRole('button', { name: 'Set address' }));
    expect(seen.find((r) => r.name === 'share.repository')?.body).toEqual({ repository: REPO });
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(now().repository).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Approve: repository address' }));
    expect(await screen.findByText(REPO)).toBeTruthy();
    expect(now().repository).toBe(REPO);

    await user.click(screen.getByRole('button', { name: 'Clear address' }));
    expect(seen.filter((r) => r.name === 'share.repository').map((r) => r.body)).toEqual([
      { repository: REPO },
      { clear: true },
    ]);
    expect(
      await screen.findByText('No repository address yet: Export writes the file and makes no link.'),
    ).toBeTruthy();
    expect(now().repository).toBeNull();
  });

  it('each approved share has its own Export: the link opens in a new tab with no opener, and the download holds the exact bytes', async () => {
    const user = userEvent.setup();
    const one = approvedShare('00000000000000c1', 'a'.repeat(64), 'Keep it short, then wait quietly.');
    const two = approvedShare('00000000000000c2', 'c'.repeat(64), 'Ask one clear question at a time.');
    const { seen } = stand({ on: true, shares: [one, two], repository: REPO });

    const exports = await screen.findAllByRole('button', { name: /^Export share/ });
    expect(exports.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Export share 00000000000000c1',
      'Export share 00000000000000c2',
    ]);
    await user.click(screen.getByRole('button', { name: 'Export share 00000000000000c1' }));
    expect(seen.filter((r) => r.name === 'share.export').map((r) => r.body)).toEqual([{ id: '00000000000000c1' }]);

    const link = await screen.findByRole('link', { name: 'Open the issue form for share 00000000000000c1' });
    expect(link.getAttribute('href')).toBe(linkOf(one.file as string));
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')?.split(' ')).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    const download = screen.getByRole('link', { name: 'Download lesson-00000000000000c1.yaml' });
    expect(download.getAttribute('download')).toBe('lesson-00000000000000c1.yaml');
    const href = download.getAttribute('href') as string;
    expect(decodeURIComponent(href.slice(href.indexOf(',') + 1))).toBe(one.file);
    // Only the share exported shows its link.
    expect(screen.queryByRole('link', { name: 'Open the issue form for share 00000000000000c2' })).toBeNull();
  });

  it('with no repository address Export offers the download and says to set the address', async () => {
    const user = userEvent.setup();
    const one = approvedShare('00000000000000c3', 'a'.repeat(64), 'Keep it short, then wait quietly.');
    stand({ on: true, shares: [one] });
    await user.click(await screen.findByRole('button', { name: 'Export share 00000000000000c3' }));
    expect(await screen.findByRole('link', { name: 'Download lesson-00000000000000c3.yaml' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open the issue form/ })).toBeNull();
    expect(screen.getByText(/Set the repository address first/)).toBeTruthy();
  });
});
