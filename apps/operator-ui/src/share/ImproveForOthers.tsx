// "Improve for others" on the Settings screen (PANT-3499, s23-setting-and-approval, D110, D41). The help of the
// setting is shown before it is switched on; switching on only asks and waits for Approve here; switching off takes
// effect once confirmed. Each waiting share is shown byte for byte in a monospaced block under the line of section 4.2,
// with its own Approve (which asks `share.approve` with that share's id and the hash this page showed, then waits for
// Approve here), a reword of one lesson and Drop. There is no approve-all: each share is its own ask and its own click.
// PANT-3500 (s23-export): the repository address waits for Approve here and clears at once; each approved share has its
// own Export, which writes the file into the exports folder and shows the prefilled issue link, opened in a new tab
// with no opener, and a download of the exact bytes. The person files it on GitHub themselves; Cardea sends nothing.
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { Operations, ShareRow } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { WAITING } from '../wizard/Review';

type ShareView = Operations['share.list']['output'];

const failed = (error: unknown, fallback: string) => (error instanceof OperationError ? error.message : fallback);

/** One waiting share: its file, its hash and kinds, Approve, a reword and Drop. */
function WaitingShare({ share, notice, changed }: { share: ShareRow; notice: string; changed(): Promise<void> }) {
  const { client } = useServices();
  const [waiting, setWaiting] = useState<PendingApproval | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const hash = share.hash ?? '';

  const approve = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const result = await client.call('share.approve', { id: share.id, hash });
      if (result.kind === 'pending_approval') setWaiting(result.approval);
      else await changed();
    } catch (error) {
      setProblem(failed(error, 'Not asked; try again.'));
    } finally {
      setBusy(false);
    }
  };

  const reword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setProblem(null);
    setBusy(true);
    try {
      await client.call('share.edit', {
        id: share.id,
        lesson: Number(form.get('lesson')),
        text: String(form.get('text') ?? ''),
      });
      await changed();
    } catch (error) {
      setProblem(failed(error, 'Not reworded; try again.'));
    } finally {
      setBusy(false);
    }
  };

  const drop = async (confirm: Confirm) => {
    setProblem(null);
    try {
      await client.call('share.drop', { id: share.id }, { confirm });
      await changed();
    } catch (error) {
      setProblem(failed(error, 'Not dropped; try again.'));
    }
  };

  return (
    <li className="share" data-share={share.id} data-hash={hash}>
      <p className="small">{notice}</p>
      <pre className="mono share-file" data-file={share.id}>
        {share.file}
      </pre>
      <p className="small muted">
        hash <code>{hash}</code> · kinds {share.kinds.join(', ')}
      </p>
      {waiting ? (
        <div className="pending-approval" data-approval={waiting.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere
            key={waiting.id}
            id={waiting.id}
            label={`share ${share.id}`}
            onApproved={() => void changed()}
            onRefused={() => setWaiting(null)}
          />
        </div>
      ) : (
        <div className="actions">
          <Button disabled={busy} aria-label={`Approve share ${share.id}`} onClick={() => void approve()}>
            Approve
          </Button>
          <ConfirmButton label={`Drop share ${share.id}`} variant="secondary" disabled={busy} run={drop} />
        </div>
      )}
      <details>
        <summary className="small">Reword a lesson</summary>
        <form className="setting-edit" onSubmit={(event) => void reword(event)} autoComplete="off">
          <label className="small" htmlFor={`${id}-lesson`}>
            Lesson
          </label>
          <input id={`${id}-lesson`} name="lesson" className="field" type="number" min={1} max={5} defaultValue={1} />
          <label className="small" htmlFor={`${id}-text`}>
            New wording
          </label>
          <input id={`${id}-text`} name="text" className="field" required />
          <Button type="submit" variant="secondary" disabled={busy}>
            Reword
          </Button>
          <p className="small muted">The whole share is checked again, and it needs its own approval after.</p>
        </form>
      </details>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
    </li>
  );
}

/** One approved share: its id and hash, and Export with the link(s) and the download it gives. */
function ApprovedShare({ share }: { share: ShareRow }) {
  const { client } = useServices();
  const [exported, setExported] = useState<Operations['share.export']['output'] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const result = await client.call('share.export', { id: share.id });
      if (result.kind === 'done') setExported(result.data);
    } catch (error) {
      setProblem(failed(error, 'Not exported; try again.'));
    } finally {
      setBusy(false);
    }
  };

  const name = `lesson-${share.id}.yaml`;
  return (
    <li data-share={share.id}>
      {share.id} · hash <code>{share.hash}</code>{' '}
      <Button variant="secondary" disabled={busy} aria-label={`Export share ${share.id}`} onClick={() => void run()}>
        Export
      </Button>
      {exported ? (
        <div className="actions">
          {exported.links.map((link, i) => (
            <a
              key={link}
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open the issue form for share ${share.id}${exported.links.length === 1 ? '' : ` (part ${i + 1})`}`}
            >
              {exported.links.length === 1 ? 'Open the issue form' : `Open the issue form, part ${i + 1}`}
            </a>
          ))}
          <a
            href={`data:text/yaml;charset=utf-8,${encodeURIComponent(exported.file)}`}
            download={name}
            aria-label={`Download ${name}`}
          >
            Download {name}
          </a>
          {exported.links.length === 0 ? <StatusLine tone="warn">{exported.next}</StatusLine> : null}
        </div>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
    </li>
  );
}

/** The public repository a link is made for: setting it waits for Approve here, clearing it takes effect at once. */
function RepositoryAddress({ repository, changed }: { repository: string | null; changed(): Promise<void> }) {
  const { client } = useServices();
  const [waiting, setWaiting] = useState<PendingApproval | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();

  const set = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setProblem(null);
    try {
      const result = await client.call('share.repository', { repository: String(form.get('repository') ?? '').trim() });
      if (result.kind === 'pending_approval') setWaiting(result.approval);
      else await changed();
    } catch (error) {
      setProblem(failed(error, 'Not asked; try again.'));
    }
  };

  const clear = async () => {
    setProblem(null);
    try {
      await client.call('share.repository', { clear: true });
      await changed();
    } catch (error) {
      setProblem(failed(error, 'Not cleared; try again.'));
    }
  };

  const done = async () => {
    setWaiting(null);
    await changed();
  };

  return (
    <div className="repository-address">
      {repository === null ? (
        <p className="small muted">No repository address yet: Export writes the file and makes no link.</p>
      ) : (
        <div className="setting-h">
          <span className="setting-name">Repository address</span>
          <span className="setting-value">{repository}</span>
        </div>
      )}
      {waiting ? (
        <div className="pending-approval" data-approval={waiting.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere
            key={waiting.id}
            id={waiting.id}
            label="repository address"
            onApproved={() => void done()}
            onRefused={() => void done()}
          />
        </div>
      ) : (
        <form className="setting-edit" onSubmit={(event) => void set(event)} autoComplete="off">
          <label className="small" htmlFor={`${id}-repository`}>
            Repository address
          </label>
          <input id={`${id}-repository`} name="repository" className="field" placeholder="owner/name" required />
          <Button type="submit" variant="secondary">
            Set address
          </Button>
          {repository === null ? null : (
            <Button variant="secondary" onClick={() => void clear()}>
              Clear address
            </Button>
          )}
        </form>
      )}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
    </div>
  );
}

export function ImproveForOthers({ slug }: { slug: string }) {
  const { client } = useServices();
  const [view, setView] = useState<ShareView | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [outOfReach, setOutOfReach] = useState(false);
  const [switching, setSwitching] = useState<PendingApproval | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  const reload = useCallback(async () => {
    try {
      const result = await client.call('share.list', {});
      if (result.kind === 'done') setView(result.data);
      setUnreadable(false);
    } catch (error) {
      // A session limited to some receptionists has no say over the whole install: the card is left out.
      if (error instanceof OperationError && error.code === 'forbidden') setOutOfReach(true);
      else setUnreadable(true);
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const switchOn = async () => {
    setProblem(null);
    setNotice(null);
    try {
      const result = await client.call('share.set', { on: true });
      if (result.kind === 'pending_approval') setSwitching(result.approval);
      else await reload();
    } catch (error) {
      setProblem(failed(error, 'Not asked; try again.'));
    }
  };

  const switchOff = async (confirm: Confirm) => {
    setProblem(null);
    setNotice(null);
    try {
      const result = await client.call('share.set', { on: false }, { confirm });
      if (result.kind === 'done') setNotice(`Switched off. ${result.data.deleted} share(s) not approved were deleted.`);
      await reload();
    } catch (error) {
      setProblem(failed(error, 'Not switched off; try again.'));
    }
  };

  const prepare = async () => {
    setProblem(null);
    setNotice(null);
    setPreparing(true);
    try {
      const result = await client.call('share.prepare', { slug });
      if (result.kind === 'done') {
        const { prepared, refused } = result.data;
        setNotice(`${prepared.length} share(s) prepared; ${refused} lesson(s) refused by the check and kept nowhere.`);
      }
      await reload();
    } catch (error) {
      setProblem(failed(error, 'Nothing prepared; try again.'));
    } finally {
      setPreparing(false);
    }
  };

  const switched = async (approved: boolean) => {
    setSwitching(null);
    await reload();
    setNotice(approved ? 'Improve for others is on.' : 'Turned down: it stays off.');
  };

  const waiting = view?.shares.filter((s) => s.state === 'waiting') ?? [];
  const approved = view?.shares.filter((s) => s.state === 'approved') ?? [];

  if (outOfReach) return null;
  return (
    <section className="card settings-group improve-for-others" aria-labelledby="improve-for-others-h">
      <h2 id="improve-for-others-h">Share what your receptionist learned</h2>
      {unreadable ? <StatusLine tone="bad">Could not read improve for others.</StatusLine> : null}
      {view === null ? null : (
        <>
          <details>
            <summary>What is shared, and what never is</summary>
            <ul className="small" aria-label="What improve for others does">
              {view.help.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
          <div className="setting-h" data-on={view.on ? 'yes' : 'no'}>
            <span className="setting-name">Improve for others</span>
            <span className="setting-value">{view.on ? 'on' : 'off'}</span>
          </div>
          {switching ? (
            <div className="pending-approval" data-approval={switching.id}>
              <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
              <ApproveHere
                key={switching.id}
                id={switching.id}
                label="improve for others"
                onApproved={() => void switched(true)}
                onRefused={() => void switched(false)}
              />
            </div>
          ) : view.on ? (
            <div className="actions">
              <Button variant="secondary" disabled={preparing} onClick={() => void prepare()}>
                {preparing ? 'Preparing...' : 'Prepare shares'}
              </Button>
              <ConfirmButton label="Switch off" variant="secondary" run={switchOff} />
            </div>
          ) : (
            <div className="actions">
              <Button onClick={() => void switchOn()}>Switch on</Button>
            </div>
          )}
          <RepositoryAddress repository={view.repository} changed={reload} />
          {notice ? <StatusLine tone="ok">{notice}</StatusLine> : null}
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          {waiting.length > 0 ? (
            <>
              <h3>Waiting for you</h3>
              <ul className="shares" aria-label="Waiting shares">
                {waiting.map((share) => (
                  <WaitingShare key={`${share.id}-${share.hash}`} share={share} notice={view.notice} changed={reload} />
                ))}
              </ul>
            </>
          ) : null}
          {approved.length > 0 ? (
            <>
              <h3>Approved</h3>
              <ul className="small" aria-label="Approved shares">
                {approved.map((share) => (
                  <ApprovedShare key={share.id} share={share} />
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
