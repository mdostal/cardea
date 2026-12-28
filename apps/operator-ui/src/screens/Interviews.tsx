// The setup interviews a receptionist held (S16-10): choose one, and read, change and create what it drafted
// (InterviewReview.tsx). The talk held on the start page has its own page (PANT-3461).

import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { IntakeHead } from '../api/operations';
import { NoReceptionist, useChosen } from '../app/chosen';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { InterviewReview } from '../setup/InterviewReview';
import { START_PATH } from '../setup/Start';
import { TALK_SETUP_PATH } from '../setup/TalkSetup';

const messageOf = (error: unknown, fallback: string) =>
  error instanceof OperationError || error instanceof Error ? error.message : fallback;

export function Interviews() {
  const { client } = useServices();
  const chosen = useChosen();
  const { slug } = chosen;
  const [interviews, setInterviews] = useState<IntakeHead[] | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    setInterviews(null);
    setName(null);
    client
      .call('intake.list', { slug })
      .then((res) => {
        if (!live || res.kind !== 'done') return;
        // The short talks about missing facts belong to the Knowledge screen (PANT-3520).
        setInterviews(res.data.interviews.filter(({ name }) => !name.startsWith('gaps-')));
      })
      .catch((err: unknown) => live && setError(messageOf(err, 'Could not list the interviews.')));
    return () => {
      live = false;
    };
  }, [client, slug]);

  if (!slug) {
    return (
      <section className="stack">
        <h1>Interviews</h1>
        <NoReceptionist chosen={chosen} />
      </section>
    );
  }

  return (
    <section className="stack" aria-labelledby="screen-title">
      <h1 id="screen-title">Interviews</h1>
      <p className="small muted">
        Review what a setup interview drafted, change anything, and create all the receptionists at once. They are
        created only after you approve the whole batch; the connections come after.
      </p>
      <p>
        <Link href={TALK_SETUP_PATH}>Talk through a new setup</Link>, or go on with the one you started.
      </p>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}

      {interviews === null ? null : interviews.length === 0 ? (
        <EmptyState title="No interviews yet">
          <Link href={START_PATH}>Say what you want in the setup chat</Link>, and your assistants are drafted from it.
        </EmptyState>
      ) : (
        <ul className="row wrap" aria-label="Interviews">
          {interviews.map((one) => (
            <li key={one.name}>
              <Button
                variant={one.name === name ? 'primary' : 'secondary'}
                aria-pressed={one.name === name}
                onClick={() => setName(one.name)}
              >
                {one.name} ({one.receptionists})
              </Button>
            </li>
          ))}
        </ul>
      )}

      {name === null ? null : <InterviewReview key={`${slug}/${name}`} slug={slug} name={name} />}
      <TestCallStatus key={slug} />
    </section>
  );
}

function TestCallStatus() {
  const { client } = useServices();
  const [page, setPage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    setError(null);
    setPage(null);
    try {
      const res = await client.call('intake.test_calls', {});
      if (res.kind === 'done') setPage(res.data.page);
    } catch (err) {
      setError(messageOf(err, 'Could not load test calls.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" aria-label="Test calls">
      <h2>Test calls</h2>
      <p>Once they are created, check how each one did on its test calls.</p>
      <Button variant="secondary" disabled={busy} onClick={() => void refresh()}>
        {busy ? 'Loading test calls…' : page === null ? 'Show test calls' : 'Refresh test calls'}
      </Button>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
      {page === null ? null : <output className="untrusted">{page}</output>}
    </section>
  );
}
